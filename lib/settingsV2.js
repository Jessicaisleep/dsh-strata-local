import { createHash } from 'node:crypto'

// Only publish typed, non-executable settings. Never proxy arbitrary engine args,
// environment overrides, paths, MCP servers or unfiltered settings responses.
const labels = new Map(Object.entries({
  fit_max_tokens:'根据剩余上下文调整输出', reasoning_budget_tokens:'思考令牌预算',
  aliases:'API 模型别名', idle_unload_s:'空闲多少秒后卸载', lazy_load:'首次请求时加载',
  parallel:'并发请求数', engine_silence_s:'引擎静默超时（秒）', api_monitor:'API 监控',
  glimmer_effort:'默认思考强度', effort:'默认思考强度', nemo_effort:'默认思考强度', dsv41_effort:'默认思考强度',
  thinking:'启用思考', ling_mtp:'预测草稿', q4_mtp:'预测草稿', drafting:'预测草稿', q4_loop:'循环推理',
  vram_elastic:'动态显存', vram_reserve_mib:'预留显存（MiB）', prompt_cache_spread:'提示缓存分配',
  vision_tokens:'图片令牌上限', vision_min_tokens:'图片令牌下限',
  mcp_timeout_s:'MCP 超时（秒）', mcp_max_rounds:'最大工具调用轮次', mcp_max_result_chars:'工具结果字符上限',
}))
const groups = { Responses:'响应', Serving:'API 服务' }
const choices = { auto:'自动',off:'关闭',on:'开启',yes:'开启',no:'关闭',gpu:'显卡',cpu:'处理器',work:'兼顾其他应用',performance:'优先性能',resident:'常驻内存',mmap:'从磁盘读取',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',none:'无',dflash2:'DFlash 2',mtp:'MTP' }
const queue = new Set()
const contextLabel = n => n % 1048576 === 0 ? `${n/1048576}M` : n % 1024 === 0 ? `${n/1024}K` : String(n)
const contextValid = n => Number.isInteger(n) && n >= 1024 && n <= 16777216
const options = values => [...new Set(values)].map(value => ({ value, label:typeof value==='number' ? contextLabel(value) : Object.hasOwn(choices,value) ? choices[value] : value }))
const endpointError = '无法读取 Strata 桌面配置。请打开 Strata 桌面端并检查端口；独立模式可使用已有配置加载。'

function buildFields(native,m,s) {
  const fields=[]
  function run(key,label,value,items,basic=false,description='') {
    if(!items.includes(value)) return
    fields.push({key,label,value,default:value,required:true,section:'run',group:'运行设置',description,basic,type:'select',options:options(items)})
  }
  const contexts = [...(Array.isArray(native.catalog?.contexts)?native.catalog.contexts:[]),m.context].filter(contextValid).sort((a,b)=>a-b)
  run('context','对话上下文',m.context,contexts,true,'上下文越大，占用的内存越多。')
  if(m.visionPrepared && !m.picturesMissing) run('vision','图片识别',m.visionEnabled ? m.visionDevice || 'yes' : 'no',['no','yes','gpu','cpu'],true)
  run('resourceProfile','资源分配',m.resourceProfile,['work','performance'])
  run('low_ram','低内存模式',m.lowRamMode,['auto','resident','mmap'])
  const values=s.values
  const draftKey=values.q4_mtp!=null?'q4_mtp':values.ling_mtp!=null?'ling_mtp':'drafting'
  for(const f of native.fields) {
    const key=f.id
    if(!labels.has(key) || f.supported===false || !Object.hasOwn(values,key)) continue
    if(['q4_mtp','ling_mtp','drafting'].includes(key) && key!==draftKey) continue
    if((key.endsWith('effort') || ['thinking','q4_loop'].includes(key)) && values[key]==null) continue
    if(key.startsWith('vision_') && !m.visionPrepared) continue
    const basic=key===draftKey
    const field={key,label:labels.get(key),basic,section:basic?'run':'engine',group:basic?'运行设置':key.startsWith('mcp_')?'MCP 工具':groups[f.group] || f.group || '引擎设置',description:s.hints?.[key] || f.hint || '',default:null,value:values[key]??null}
    if(f.type==='boolean') field.type='boolean'
    else if(f.type==='number' && Number.isSafeInteger(f.min) && Number.isSafeInteger(f.max)) Object.assign(field,{type:'number',min:f.min,max:f.max,step:1})
    else if(f.type==='enum' && Array.isArray(f.choices)) {
      const items=f.choices.filter(x=>typeof x==='string')
      if(key==='q4_mtp' && !m.draftMissing) items.push('dflash2')
      if(field.value!=null && !items.includes(field.value)) continue
      Object.assign(field,{type:'select',options:options(items)})
    } else if(key==='aliases' && f.type==='array') Object.assign(field,{type:'text',value:Array.isArray(field.value)?field.value.join(', '):null,description:'使用英文逗号分隔，最多 24 个名称。'})
    else continue
    fields.push(field)
  }
  return fields
}
function checked(f,value) {
  if(value===null && !f.required) return null
  if(f.type==='number' && Number.isSafeInteger(value) && value>=f.min && value<=f.max) return value
  if(f.type==='boolean' && typeof value==='boolean') return value
  if(f.type==='select' && f.options.some(o=>o.value===value)) return value
  if(f.key==='aliases' && typeof value==='string') {
    if(!value.trim()) return null
    const names=value.split(',').map(x=>x.trim())
    if(names.length<=24 && new Set(names).size===names.length && names.every(x=>/^[\p{L}\p{N}_.:/ -]{1,80}$/u.test(x))) return names
  }
  throw Error(`${f.label}：请检查输入范围或选项。`)
}
export async function settingsV2(input,runtime) {
  const {id,action,changes,expected}=input??{}
  const port=Number(runtime.getConfig().port)
  if(!Number.isInteger(port)||port<1||port>65535||typeof id!=='string'||! /^[a-z0-9_-][a-z0-9_.-]*$/.test(id)||!['read','save'].includes(action)) throw Error('模型或操作无效。')
  const modelPath=`/models/${id}/`
  async function request(path,payload) {
    let res
    try {
      res=await fetch(`http://127.0.0.1:${port}/api/native${path}`,{redirect:'error',signal:AbortSignal.timeout(15000),...(payload?{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(payload)}:{})})
    } catch { throw Error(payload?'保存请求中断，结果未知。请重新读取后再操作。':endpointError) }
    if([401,403].includes(res.status)) throw Error('Strata 桌面端未授权此操作，请在官方客户端修改设置。')
    if(!res.ok) throw Error(payload?`Strata 拒绝保存（HTTP ${res.status}），请检查设置及当前运行任务。`:endpointError)
    const data=await res.json().catch(()=>null)
    if(!data||data.ok===false) throw Error(payload?'未确认保存结果，请重新读取。':endpointError)
    return data
  }
  async function read() {
    const list=await runtime.manager.list()
    const entry=list.models.find(m=>m.id===id)
    if(!entry) throw Error('模型已变更，请刷新列表。')
    if(action==='save' && list.busy) throw Error('请等待当前模型任务完成后再保存。')
    const [native,s]=await Promise.all([request(''),request(modelPath+'settings')])
    const m=native.installed?.models?.find(x=>x.model===id)
    if(!m||!Array.isArray(native.fields)||s.model!==id||!s.values) throw Error(endpointError)
    const fields=buildFields(native,m,s)
    const revision=createHash('sha256').update(JSON.stringify([id,port,fields,m.readiness?.revision])).digest('hex')
    const h=native.hardware??{},g=h.gpus?.find(x=>x.index===m.gpu)??h.gpus?.[0]
    return {id,revision,fields,running:entry.running,restartNeeded:!!s.restartNeeded,hardware:{gpu:g?.name??'',vramGB:g?.vram_gb??null,ramGB:h.ram_gb??null,availableGB:h.ram_available_gb??null},message:s.restartNeeded?'设置已变更，重新加载模型后生效。':''}
  }
  if(action==='read') return read()
  const lock=`${port}:${id}`
  if(queue.has(lock)) throw Error('该模型正在保存，请稍候。')
  queue.add(lock)
  let saved=false
  try {
    const state=await read()
    if(expected!==state.revision) throw Error('模型设置已变化，请重新打开设置后再操作。')
    if(!changes||typeof changes!=='object'||Array.isArray(changes)) throw Error('设置参数无效。')
    const run={},values={}
    for(const [key,value] of Object.entries(changes)) {
      const f=state.fields.find(x=>x.key===key)
      if(!f) throw Error('包含当前模型不支持的设置。')
      if(value===f.value) continue
      const patch=f.section==='run'?run:values
      patch[key]=checked(f,value)
    }
    if(Object.keys(run).length){await request(modelPath+'run-settings',run); saved=true}
    if(Object.keys(values).length){await request(modelPath+'settings',{values}); saved=true}
    if(!saved) return {...state,message:'没有需要保存的更改。'}
    const updated=await read()
    return {...updated,message:updated.restartNeeded||updated.running?'已保存，重新加载模型后生效。':'已保存，下次加载时生效。'}
  } catch(error) {
    if(saved) throw Error(`部分设置已提交，请重新读取并核对。${error.message}`)
    throw error
  } finally {queue.delete(lock)}
}

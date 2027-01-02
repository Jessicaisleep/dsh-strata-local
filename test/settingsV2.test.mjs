import test from 'node:test'
import assert from 'node:assert/strict'
import { settingsV2 } from '../lib/settingsV2.js'

function setup(t) {
  const model={model:'sample',context:8192,visionPrepared:true,visionEnabled:true,resourceProfile:'work'}
  const values={aliases:null,parallel:1,env:{secret:'hidden'},q4_mtp:'on'}
  const native={installed:{models:[model]},catalog:{contexts:[8192,32768]},fields:[
    {id:'parallel',type:'number',min:1,max:4}, {id:'aliases',type:'array'},
    {id:'q4_mtp',type:'enum',choices:['auto','off','on']}, {id:'env',type:'string'},
  ]}
  const writes=[]
  const runtime={getConfig:()=>({port:47831}),manager:{list:async()=>({models:[{id:'sample',running:false}]})}}
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const path=new URL(url).pathname
    assert.equal(init.redirect,'error')
    if(init.method==='PATCH') {
      const data=JSON.parse(init.body)
      writes.push({path,data})
      if(runtime.reject&&path.endsWith('/settings')) return Response.json({}, {status:403})
      if(path.endsWith('/run-settings'))Object.assign(model,data)
      else Object.assign(values,data.values)
      return Response.json({ok:true})
    }
    return Response.json(path==='/api/native'?native:{model:model.model,values})
  })
  const call=(action,params={})=>settingsV2({id:'sample',action,...params},runtime)
  return {call,writes,values,runtime}
}

test('公开安全选项，按模型和设置类别保存最小变更，读回结果',async t=>{
  const {call,writes}=setup(t)
  const state=await call('read')
  assert.ok(!JSON.stringify(state).includes('hidden'))
  const next=await call('save',{expected:state.revision,changes:{context:32768,q4_mtp:'off',parallel:2,aliases:'abc, coding'}})
  assert.notEqual(next.revision,state.revision)
  assert.deepEqual(writes,[{path:'/api/native/models/sample/run-settings',data:{context:32768,q4_mtp:'off'}},{path:'/api/native/models/sample/settings',data:{values:{parallel:2,aliases:['abc','coding']}}}])
  assert.equal(next.fields.find(f=>f.key==='parallel').value,2)
})
test('过期、未知或越界输入不触发任何写入',async t=>{
  const {call,writes,values}=setup(t)
  const {revision:expected}=await call('read')
  for(const changes of [{env:{}},{args:[]},{context:8293},{context:null},{context:32768,parallel:5},{parallel:'1'},{q4_mtp:'hack'},{aliases:'abc,abc'}]) await assert.rejects(call('save',{changes,expected}))
  await assert.rejects(call('read',{id:'..'}))
  values.parallel=2
  await assert.rejects(call('save',{changes:{parallel:3},expected}),/已变化/)
  assert.equal(writes.length,0)
})
test('拒绝写入时提示授权与部分保存，不重试',async t=>{
  const {call,writes,runtime}=setup(t)
  const {revision:expected}=await call('read')
  runtime.reject=true
  await assert.rejects(call('save',{expected,changes:{context:32768,parallel:2}}),/部分设置.*未授权/)
  assert.equal(writes.length,2)
})

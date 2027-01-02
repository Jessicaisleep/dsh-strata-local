import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mountRoutes } from '../lib/routes.js'
import { mountTools } from '../lib/tools.js'

function fixture() {
  const routes = new Map(), tools = new Map(), calls = []
  const runtime = { manager: {
    list: async () => ({revision:'r1',models:[{id:'a',running:false}]}),
    act: async args => {
      calls.push(args)
      if (args.expected !== 'r1') throw Error('列表已变化')
      return {message:'已加载'}
    },
  } }
  const off = mountRoutes({register({path,handler}) { routes.set(path,handler); return () => routes.delete(path) }},runtime)
  mountTools({effect:f=>f(), tools:{register(t){ tools.set(t.name,t); return ()=>{} }}},runtime)
  async function request(op,method,body='',headers={}) {
    const req=Readable.from([Buffer.from(body)])
    req.method=method
    req.headers={host:'127.0.0.1:57261','content-type':'application/json',...headers}
    const res={writeHead(code){this.code=code},end(text){this.value=JSON.parse(text)}}
    await routes.get('/strata-local/manager/'+op)(req,res)
    return res
  }
  return {request,tool:tools.get('strata_local_models'),calls,routes,off}
}

test('模型管理：页面与工具读取和操作结果一致，路由可清理', async()=>{
  const {request,tool,calls,off,routes}=fixture()
  const list=await request('list','GET')
  assert.equal(list.code,200)
  assert.deepEqual(list.value,await tool.execute({action:'list'}))
  const args={action:'load',id:'a',expected:list.value.revision}
  const result=await request('act','POST',JSON.stringify(args))
  assert.equal(result.code,200)
  assert.deepEqual(result.value,await tool.execute(args))
  assert.deepEqual(calls,[args,args])
  off()
  assert.equal(routes.size,0)
})

test('拒绝跨站、错误方法、非 JSON、损坏及超长输入',async()=>{
  const {request,calls}=fixture()
  for(const [method,body,headers,code] of [
    ['GET','',{},405],['POST','{}',{origin:'https://other.invalid'},403],
    ['POST','{}',{'sec-fetch-site':'cross-site'},403],['POST','{}',{'content-type':'text/plain'},415],
    ['POST','{',{},400],['POST',' '.repeat(8200)+'{}',{},400],
  ]) assert.equal((await request('act',method,body,headers)).code,code)
  assert.equal(calls.length,0)
})

test('失败原因传回页面和工具',async()=>{
  const {request,tool}=fixture()
  const args={action:'switch',id:'a',expected:'old'}
  const result=await request('act','POST',JSON.stringify(args))
  assert.equal(result.code,409)
  assert.equal(result.value.error,'列表已变化')
  assert.deepEqual(await tool.execute(args),{ok:false,error:result.value.error})
})

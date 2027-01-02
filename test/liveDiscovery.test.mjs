import test from 'node:test'
import assert from 'node:assert/strict'
import {apply} from '../index.js'

test('原生模式实时同步端点，不保留消失的 ID，不捏造离线模型',async t=>{
  let adapter, discover, ids=[]
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(String(url),/\/v1\/models$/)
    if(ids===null) throw Error('offline')
    return Response.json({data:ids.map(id=>({id}))})
  })
  await apply({llm:{registerAdapter(_,a){adapter=a;return {replace(){}}},registerModelDiscovery(_,f){discover=f}},on(){},inject(){},effect(){}}, {enabled:true,manageEngine:false,autoStart:false,modelId:''})
  for (ids of [[],['alpha'],['alpha','beta'],['beta'],['novel-2030'],[],null]) {
    assert.deepEqual((await adapter.listModels('strata')).map(r=>r.id),ids??[])
    assert.deepEqual((await discover()).map(r=>r.id),ids??[])
  }
  await assert.rejects(adapter.pickModel(),/未发现可用模型/)
  ids=['new-live-id']
  assert.equal(await adapter.pickModel(),'new-live-id')
  assert.equal((await adapter.deps.prepareRequest('old-id')).error.code,'STRATA_MODEL_NOT_RUNNING')
  assert.equal((await adapter.deps.prepareRequest('new-live-id')).model,'new-live-id')
})

import fs from 'node:fs'
import vm from 'node:vm'
test('native catalog announces restart and switch without repeated refresh',async t=>{
  let ids=[], updates=0, clean=[],adapter,discover
  t.mock.timers.enable({apis:['setTimeout']})
  const probe=t.mock.method(globalThis,'fetch',async ()=>Response.json({data:ids.map(id=>({id}))}))
  await apply({llm:{registerAdapter(_,a){adapter=a;return {replace(){updates++}}},registerModelDiscovery(_,f){discover=f}},on(){},inject(){},effect(fn){clean.push(fn())}}, {enabled:true,manageEngine:false,autoStart:false})
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(5000);await settle()
  assert.equal(probe.mock.callCount(),0)
  await Promise.all([adapter.listModels('strata'),discover(),discover()])
  assert.equal(probe.mock.callCount(),1)
  assert.equal(updates,0)
  for(const [models,n] of [[['a'],1],[['a'],1],[[],1],[['a'],1],[[],1],[[],2],[['a'],3],[['b'],4]]){
    ids=models;t.mock.timers.tick(5000);await settle();assert.equal(updates,n)
  }
  clean.forEach(fn=>fn?.());ids=[];t.mock.timers.tick(5000);await settle();assert.equal(updates,4)
})
test('插件卸载时中止未完成的轮询，不再通知宿主', async t => {
  let adapter, signal, updates=0
  const clean=[]
  t.mock.timers.enable({apis:['setTimeout']})
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    if (!signal) {
      signal=opts.signal
      return Response.json({data:[{id:'alpha'}]})
    }
    signal=opts.signal
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  })
  await apply({llm:{registerAdapter(_,a){adapter=a;return {replace(){updates++}}}},on(){},inject(){},effect(fn){clean.push(fn())}}, {manageEngine:false})
  await adapter.listModels('strata')
  const initial=signal
  t.mock.timers.tick(5000)
  assert.notEqual(signal,initial)
  clean.forEach(fn=>fn?.())
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(signal.aborted,true)
  assert.equal(updates,0)
})

test('settings slot mounts without waiting for namespace mirror',()=>{
  let plugin,slot
  vm.runInNewContext(fs.readFileSync(new URL('../client.js',import.meta.url),'utf8'),{window:{__ModuleLoader__:{load(m){plugin=m.factory(()=>({}))}}}})
  plugin.apply({effect:fn=>fn(),configForms:{get:()=>({})},slots:{inject:(_,fn)=>fn(),register(s){slot=s;return ()=>{}}}})
  assert.equal(slot.id,'strata-local');assert.equal(slot.name,'settings.section')
})

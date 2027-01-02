import test from 'node:test'
import assert from 'node:assert/strict'
import { StrataAdapter } from '../lib/adapter.js'

const frame = delta => `data: ${JSON.stringify({choices:[{delta}]})}\n\n`
function setup(t, body) {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body, {
    headers: { 'content-type': 'text/event-stream' },
  }))
  const adapter = new StrataAdapter({ getConfig: () => ({
    baseUrl: 'http://localhost', exposeReasoning: true, streamIdleTimeoutMs: 10000,
  }) })
  return { fetch, run: signal => Array.fromAsync(adapter.stream({signal}, 'qwen')) }
}

test('高速长回复减少宿主事件，保持思考、正文、工具参数、用量顺序', async t => {
  const tool = {index:0,id:'a',function:{name:'lookup',arguments:'{"id":'}}
  const {run} = setup(t, frame({reasoning_content:'思'}).repeat(6144) + frame({content:'文'}).repeat(1024)
    + frame({tool_calls:[tool]}) + frame({tool_calls:[{index:0,function:{arguments:'42}'}}]})
    + 'data: {"choices":[{"finish_reason":"tool_calls"}],"usage":{"completion_tokens":7200}}\n\ndata: [DONE]\n\n')
  const chunks = await run()
  const deltas = chunks.filter(c => c.type === 'reasoning-delta' || c.type === 'text-delta')
  t.diagnostic(`7168 input deltas -> ${deltas.length} host deltas`)
  assert.ok(deltas.length < 200)
  assert.equal(deltas.map(c=>c.text).join(''), '思'.repeat(6144)+'文'.repeat(1024))
  const blocks = chunks.filter(c=>c.type==='block-end').map(c=>c.block)
  assert.deepEqual(blocks.map(b=>b.type), ['reasoning','text','tool-call'])
  assert.equal(blocks[2].arguments, '{"id":42}')
  assert.equal(chunks.at(-2).usage.outputTokens, 7200)
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
})

test('取消后不再派发推理请求', async t => {
  const {run,fetch} = setup(t, 'data: [DONE]\n')
  await run(AbortSignal.abort())
  assert.equal(fetch.mock.callCount(), 0)
})

test('截断的工具调用不能作为成功结果交付', async t => {
  const {run} = setup(t, frame({tool_calls:[{index:0,id:'x',function:{name:'write',arguments:'{"path":'}}]}))
  const chunks = await run()
  assert.equal(chunks.at(-1).reason.failure?.code, 'STRATA_STREAM_INCOMPLETE')
  assert.ok(!chunks.some(c=>c.type==='block-end' && c.block.type==='tool-call'))
})

test('收到 DONE 即释放连接，不等待引擎继续关闭 HTTP', async t => {
  let cancelled = false
  const {run} = setup(t, new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(frame({content:'OK'})+'data: [DONE]\n\n')) },
    pull(c) { c.enqueue(new TextEncoder().encode(frame({content:'ignored'}))); c.close() },
    cancel() { cancelled = true },
  }, {highWaterMark:0}))
  const chunks = await run()
  assert.equal(chunks.find(c=>c.type==='block-end').block.text, 'OK')
  assert.equal(cancelled, true)
})

test('无换行异常长帧有内存上限', async t => {
  const {run} = setup(t, 'data: ' + 'x'.repeat(1024 * 1024))
  assert.equal((await run()).at(-1).reason.failure?.code, 'STRATA_STREAM_LIMIT')
})

test('跨网络包的中文、表情及无尾换行结束帧完整保留', async t => {
  const bytes = new TextEncoder().encode(frame({content:'你好🌱'}) + frame({content:'测试'}) + 'data: [DONE]')
  const {run} = setup(t, new ReadableStream({
    start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close() },
  }))
  const chunks = await run()
  assert.equal(chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join(''), '你好🌱测试')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('坏帧后即使存在结束标记也不报告成功', async t => {
  const {run} = setup(t, frame({content:'A'}) + 'data: {bad\n\ndata: [DONE]\n\n')
  const chunks = await run()
  assert.equal(chunks.at(-1).reason.failure.code, 'STRATA_STREAM_INCOMPLETE')
})

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Keep only jobs started here. Never cancel another client's operation.
const jobs = new Map()
const brief = text => typeof text === 'string' ? text.slice(0, 300) : ''
function view(job) {
  const { id, state, progress, result, error } = job
  return { jobId: id, state, progress, result, error: brief(error) }
}

export async function benchmarkV2(input, runtime) {
  const { action, id, jobId } = input ?? {}
  const config = runtime.getConfig()
  const port = Number(config.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !id || typeof id !== 'string') throw new Error('模型或端口无效。')
  const base = `http://127.0.0.1:${port}`
  const http = runtime.benchmarkFetch || fetch
  async function request(path, body) {
    const response = await http(base + path, {
      signal: AbortSignal.timeout(12000), redirect: 'error',
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    })
    if ([401,403].includes(response.status)) throw new Error('Strata 未授权此操作，请在桌面端测试，或退出后使用 DSH 独立模式。')
    const value = await response.json().catch(() => null)
    if (!response.ok) throw new Error(brief(value?.error?.message || value?.error) || `Strata HTTP ${response.status}`)
    return value
  }
  const previous = jobs.get(port)
  if (action === 'report') {
    if (previous?.model === id) return view(previous)
    return { state: 'idle' }
  }
  if (action === 'status' || action === 'cancel') {
    if (!jobId || previous?.id !== jobId || previous.model !== id) throw new Error('测试任务已变化，请重新打开。')
    if (previous.state !== 'running') return view(previous)
    if (previous.controller) {
      if (action === 'cancel') previous.controller.abort()
    } else {
      const job = (await request('/api/native'))?.jobs?.find(j => j.id === jobId && j.kind === 'benchmark')
      if (!job) throw new Error('Strata 未返回该测试任务，请核实桌面端状态。')
      if (action === 'cancel' && job.state === 'running') {
        await request(`/api/native/operations/${jobId}/cancel`, {})
      }
      Object.assign(previous, view(job))
    }
    return view(previous)
  }
  if (action !== 'start') throw new Error('无效的测试操作。')
  const snapshot = await runtime.manager.list()
  const model = snapshot.models.find(m => m.id === id)
  if (!model?.running || model.disabled || snapshot.busy) throw new Error('请先加载目标模型并等待空闲。')
  if (snapshot.mode === 'desktop') {
    const state = await request('/api/native')
    const instance = state?.instances?.find(i => i.model === id && i.status === 'ready')
    if (!instance?.id || state.instances.length !== 1) throw new Error('模型实例已变化，请刷新。')
    const job = await request('/api/native/operations', { kind: 'benchmark', args: { instanceId: instance.id, model: id } })
    if (!/^[a-z0-9-]+$/.test(job?.id || '') || job.kind !== 'benchmark') throw new Error('Strata 未返回有效任务。')
    jobs.set(port, { ...view(job), id: job.id, model: id })
    return view(job)
  }
  if (snapshot.mode !== 'standalone') throw new Error('无法确认模型运行模式。')
  const runner = runtime.benchmarkRunner || (await import(pathToFileURL(join(config.strataRoot, 'host', 'server', 'benchmark.mjs')).href)).runFourStageBenchmark
  if (typeof runner !== 'function') throw new Error('此版本 Strata 不支持四项测试。')
  const models = (await request('/v1/models'))?.data
  if (models?.length !== 1 || !models[0].id) throw new Error('无法确定当前模型的 API 标识。')
  if (jobs.get(port)?.controller && jobs.get(port).state === 'running') throw new Error('已有基准测试正在运行。')
  const controller = new AbortController()
  const job = { id: randomUUID(), model: id, controller, state: 'running' }
  jobs.set(port, job)
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(900000)])
  Promise.resolve().then(() => runner({
    instance: { port, model: id, apiModelId: models[0].id, label: model.title || model.name, context: models[0].max_context_length || model.contextTokens },
    signal, onProgress: progress => { job.progress = progress },
    fetcher: async (url, init) => {
      if (url !== base + '/v1/chat/completions') throw new Error('不支持此测试地址。')
      const current = await runtime.manager.list()
      if (current.mode !== 'standalone' || current.busy || current.revision !== snapshot.revision || !current.models.some(m => m.id === id && m.running)) throw new Error('模型实例已变化，停止测试。')
      return http(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, init.signal].filter(Boolean)) })
    }
  })).then(result => {
    if (controller.signal.aborted) job.state = 'cancelled'
    else Object.assign(job, { result, state: 'done' })
  }).catch(e => Object.assign(job, { state: controller.signal.aborted ? 'cancelled' : 'error', error: brief(e.message) }))
  return view(job)
}

/**
 * Agent 工具：让模型自己也能启停引擎、看状态、改参数。
 *
 * 三条工具的分工（刻意分开，避免一个工具既要权限又要参数）：
 *   strata_status  —— 只读。引擎在不在、模型有哪些、托管状态、最近日志。
 *   strata_start   —— 拉起来 / 或者只做接管探测。带 wait 参数。
 *   strata_stop    —— 停掉我们托管的那一个。
 *
 * 参数调整不走工具，走 DSH 自己的设置页：宿主已经有 `settings.mutate`，
 * 再开一个 `strata_config` 工具会变成两套写入口，容易打架。工具只提供
 * 「读当前生效的参数」，方便模型判断该建议用户改什么。
 */

/**
 * 深拷贝并把所有 `undefined` 换成 `null`。
 *
 * 宿主的工具输出要过一遍 lossless-JSON 校验：**嵌套的 undefined 会被判成
 * `value is not lossless JSON`，整个工具调用直接失败**（这个坑踩过两次：
 * snapshot 的 model、inspectInstall 的 configFile）。与其在每个 return 里
 * 逐字段记得 ?? null，不如在出口统一洗一遍 —— 新增字段不会再把工具搞挂。
 *
 * 顺带处理 NaN / Infinity（同样不是合法 JSON）与 Class 实例（宿主只接受
 * 纯对象与数组，Date/Map 之类会被拒）。
 */
import { center } from './center.js'
function toLosslessJson(value) {
  if (value === undefined) return null
  if (value === null) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'function' || typeof value === 'symbol') return null
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(toLosslessJson)
  // Date / Map / Set / Error 等非纯对象：转成字符串，别让校验把整次调用废掉。
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return String(value)
  const out = {}
  for (const key of Object.keys(value)) {
    if (typeof key !== 'string') continue
    out[key] = toLosslessJson(value[key])
  }
  return out
}

/** 所有工具共用的输出渲染：把结果折成一段可读文本。 */
function renderResult(_args, value) {
  const text = JSON.stringify(toLosslessJson(value), null, 2)
  return [{ type: 'text', text: text.length > 8000 ? `${text.slice(0, 8000)}\n…（截断）` : text }]
}

const OUTPUT = { schema: { type: 'object' }, render: renderResult }

/** 把工具 execute 的返回值统一洗成 lossless JSON。抛错也转成结构化失败。 */
function guard(handler) {
  return async (args, exec) => {
    try {
      return toLosslessJson(await handler(args, exec))
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

/**
 * @param ctx cordis 上下文（已注入 tools）
 * @param runtime { getConfig, engine, adapters: { snapshot, install } }
 */
export function mountTools(ctx, runtime) {
  ctx.effect(() => {
    const tools = ctx.tools
    if (tools === undefined || typeof tools.register !== 'function') return () => {}

    const disposers = []
    const reg = (definition) => {
      try {
        disposers.push(tools.register(definition))
      } catch (error) {
        console.warn('[dsh-strata-local] tool register failed:', error?.message ?? error)
      }
    }

    reg({
      name: 'strata_model_center',
      description: 'STRATA: inventory for hardware and installed models; settings read/save with expected revision and changes; benchmark start/status/report/cancel. Only save or start/cancel on explicit request. Do not retry mutations.',
      parameters: {type:'object', properties:{
        op:{type:'string',enum:['inventory','settings','benchmark']}, id:{type:'string'},
        action:{type:'string',enum:['read','save','start','status','report','cancel']},
        expected:{type:'string'}, changes:{type:'object',additionalProperties:true}, jobId:{type:'string'},
      },required:['op']}, output:OUTPUT,
      execute:guard(({op,...args})=>center(runtime,op,args)),
    })
    reg({
      name: 'strata_local_models',
      description: 'List local STRATA desktop models and revision. Only on explicit user request, load, unload or switch by id with expected set to the latest revision. Switching or unloading may interrupt inference. Never retry a stale operation automatically.',
      parameters: { type: 'object', properties: {
        action: { type: 'string', enum: ['list', 'load', 'unload', 'switch'] },
        id: { type: 'string' }, expected: { type: 'string' },
      }, required: ['action'] },
      output: OUTPUT,
      execute: guard(args => args.action === 'list' ? runtime.manager.list() : runtime.manager.act(args)),
    })

    reg({
      name: 'strata_status',
      description:
        'Check the local STRATA (Qwen4) inference engine: whether the endpoint answers, which models it serves, whether this plugin is managing the process, and the current effective parameters. Use it before starting/stopping the engine or when the local model seems unavailable.',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      execute: guard(async () => {
        const config = runtime.getConfig()
        const health = await runtime.health(config.baseUrl)
        const installation = runtime.install(config.strataRoot)
        return {
          ok: true,
          endpoint: {
            baseUrl: config.baseUrl,
            running: health.running,
            latencyMs: health.latencyMs,
            models: health.models,
            model: health.model,
          },
          managed: runtime.engine.status(),
          installation: {
            root: installation.root,
            ok: installation.ok,
            python: installation.python,
            pythonOk: installation.pythonOk,
            server: installation.server,
            serverOk: installation.serverOk,
            configFile: installation.configFile,
          },
          parameters: {
            providerId: config.providerId,
            displayName: config.displayName,
            modelId: config.modelId === '' ? '(auto: endpoint 第一个)' : config.modelId,
            contextWindow: config.contextWindow,
            maxOutput: config.maxOutput,
            temperature: config.temperature,
            topP: config.topP,
            exposeReasoning: config.exposeReasoning,
            disableThinking: config.disableThinking,
            streamIdleTimeoutMs: config.streamIdleTimeoutMs,
            manageEngine: config.manageEngine,
            autoStart: config.autoStart,
            port: config.port,
            forceKill: config.forceKill,
          },
        }
      }),
    })

    reg({
      name: 'strata_start',
      description:
        'Start the local STRATA (Qwen4) engine as a managed child process and wait until its OpenAI-compatible endpoint answers. Refuses when the port is already serving (someone else started it) — report that instead of double-starting. Long operation: it may wait up to the configured startup budget while the engine loads weights.',
      parameters: {
        type: 'object',
        properties: {
          wait: {
            type: 'boolean',
            description: 'Block until the endpoint answers (default true). Set false to spawn and return immediately.',
          },
        },
        required: [],
      },
      output: OUTPUT,
      execute: guard(async (args) => {
        const config = runtime.getConfig()
        if (!config.manageEngine) {
          return {
            ok: false,
            error: 'manageEngine is off in the plugin settings, so this plugin will not spawn the engine. Start it yourself or enable manageEngine.',
          }
        }
        if (args?.wait === false) {
          const existing = await runtime.health(config.baseUrl)
          if (existing.running) {
            return { ok: false, error: 'The endpoint already answers; nothing to start.', endpoint: existing }
          }
          runtime.engine.startInBackground()
          return { ok: true, started: true, waited: false, note: 'Spawned in the background; poll strata_status for readiness.' }
        }
        const result = await runtime.engine.start()
        return { ...result, endpoint: await runtime.health(config.baseUrl) }
      }),
    })

    reg({
      name: 'strata_stop',
      description:
        'Stop the STRATA engine process this plugin started (kills the whole process tree so the GPU memory is released). Refuses when the engine was not started by this plugin — never kill a service the user launched themselves.',
      parameters: { type: 'object', properties: {}, required: [] },
      output: OUTPUT,
      execute: guard(async () => {
        const result = await runtime.engine.stop()
        return result
      }),
    })

    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          /* 已经释放过 */
        }
      }
    }
  })
}

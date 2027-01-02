/**
 * dsh-strata-local —— 在 DSH 里启动并接入本机 STRATA(Qwen4) 推理引擎。
 *
 * 四件事，四个落点：
 *   ① 启动/停止引擎   → lib/engine.js（EngineHost，托管子进程）
 *   ② 模型接入 DSH    → lib/adapter.js（StrataAdapter，注册为 provider）
 *   ③ 调参数          → Config（schemastery，设置页 + 热更新）
 *   ④ 不占内存        → 引擎只在用户显式启动时拉起，插件自身零常驻开销
 *
 * 宿主契约的三个硬约束（踩过的坑，别再改回去）：
 *
 * 1. **`inject` 里只能写必需的**。`tools`/`llm` 是必需的（缺了就没法注册），
 *    `webServer`/`settings` 是可选服务，必须留在 inject 外面用 `ctx.get()`
 *    现取——写进 inject 会让插件在没有 web 服务的组合里直接起不来。
 *
 * 2. **`export default { apply, inject, name, Config }`**。宿主 Loader 的
 *    unwrapExports 是 `exports = exports.default ?? exports`，有 default 时
 *    命名导出全被丢弃；只写 `export const Config` 会让设置页命名空间永远
 *    不注册（静默，不报错）。
 *
 * 3. **adapter 是结构类型**。不 import '@deepseek-ai/dsh-llm'：插件常被装成
 *    符号链接，而 dsh-llm 只在 app.asar 内，profile 的 node_modules 里没有，
 *    静态 import 会让整个插件 ERR_MODULE_NOT_FOUND。
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Config, resolveConfig } from './lib/config.js'
import { EngineHost, snapshot, inspectInstall, probeModels } from './lib/engine.js'
import { StrataAdapter } from './lib/adapter.js'
import { mountTools } from './lib/tools.js'
import { mountRoutes } from './lib/routes.js'
import { LlamaHost, llamaBaseUrl, llamaModelAlias } from './lib/llamaServer.js'
import {
  activeProfileConfig,
  configForProfile,
  findProfile,
  loadRegistry,
  setActiveProfile,
} from './lib/modelProfiles.js'

/** ESM 里没有全局 require，读图时要用（延迟到真正调用时才 require）。 */
const nodeRequire = createRequire(import.meta.url)

export const name = 'dsh-strata-local'
export const inject = ['llm']
import nativeControl from './lib/manager.cjs'

/**
 * 插件主体。Loader 先用 `Config` 校验 entry config（补齐默认值），再把结果
 * 交进来；设置页保存后宿主发 `loader/volatile-update`，我们原地刷新快照。
 */
export async function apply(ctx, entryConfig) {
  const dataDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'data', 'dsh-strata-local')
  let config = resolveConfig(entryConfig, dataDir)

  const logger = {
    info: (message) => console.log(`[dsh-strata-local] ${message}`),
    warn: (message) => console.warn(`[dsh-strata-local] ${message}`),
  }

  // 引擎每次 spawn 都用当前 active 模型档案的参数和 configFile。
  const engineConfigForCurrent = () => activeProfileConfig(config).config
  const engine = new EngineHost(() => engineConfigForCurrent(), logger)
  const llama = new LlamaHost(() => config, logger)

  // 复用任务控制器，不缓存模型目录或运行状态。
  let native, nativeKey
  function controller() {
    const key = JSON.stringify([config.strataRoot, config.port])
    if (key !== nativeKey) {
      native = nativeControl.createManager(config.strataRoot, { port: config.port })
      nativeKey = key
    }
    return native
  }
  const blockedReason = () => {
    if (config.manageEngine || engine.status().alive) return '当前使用插件托管引擎，请先停止托管并关闭引擎管理，再操作本地模型。'
    if (![`http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`].includes(config.baseUrl.replace(/\/$/, ''))) return '请将推理端点设为本机地址，并与 STRATA 端口保持一致。'
  }
  const manager = {
    async list() {
      const state = await controller().list()
      const reason = blockedReason()
      return reason ? { ...state, message: reason, models: state.models.map(m => ({ ...m, disabled: reason })) } : state
    },
    async act(input) {
      const reason = blockedReason()
      if (reason) throw new Error(reason)
      const { action, id, expected } = input ?? {}
      if (!['load','unload','switch'].includes(action) || ![id, expected].every(v => typeof v === 'string' && v.length > 0)) throw new Error('操作参数不完整，请刷新列表。')
      return controller().act({ action, id, expected })
    },
  }
  // 同一端点只保留正在进行的探测。列表、选择器和请求准备不重复打开连接。
  const lifetime = new AbortController()
  const probes = new Map()
  const probe = (url) => {
    if (!probes.has(url)) {
      probes.set(url, probeModels(url, 2500, lifetime.signal).finally(() => probes.delete(url)))
    }
    return probes.get(url)
  }
  let catalog
  const catalogKey = (base, ids) => JSON.stringify([base.baseUrl, ids ?? []])
  const models = async () => {
    // 只有旧托管模式能根据档案自动拉起模型；原生模式只公布实际服务的 ID。
    let ids
    try {
      const profileIds = (config.manageEngine ? loadRegistry(config).profiles : [])
        .filter((profile) => profile.available !== false)
        .map((profile) => profile.id)
      if (profileIds.length > 0) ids = profileIds
    } catch {
      /* registry 读失败时退回端点探测 */
    }
    if (ids === undefined) {
      const current = config
      ids = await probe(current.baseUrl)
      if (current === config && !current.manageEngine && current.enabled) {
        catalog ??= catalogKey(current, ids)
      }
    }
    // llama-server 模型是额外选项：与 STRATA 引擎的模型并存，不替换引擎。
    if (config.llamaEnabled === true) {
      return [...(Array.isArray(ids) ? ids : []), llamaModelAlias(config)]
    }
    return ids
  }

  /** 端点健康快照（不走缓存，面板要真实读数）。 */
  const health = async (baseUrl) => snapshot(baseUrl)
  const install = (root) => inspectInstall(root)

  /**
   * 处理一次模型请求：找到对应档案、切换 active 模型，必要时才拉起/重启托管引擎。
   * 注意：这里只在“真的有请求要发”时做，不会在插件加载或设置页保存时启动引擎。
   * 没有 profile 时退回旧的单模型行为。
   */
  const prepareRequest = async (requestedModel, signal) => {
    const base = config
    // 标题专用动态别名：只用当前端点，不加载或切换模型。
    if (requestedModel === 'strata-current') {
      const model = (await probe(base.baseUrl))?.[0]
      if (!model) return { error: { message: 'STRATA 当前没有运行中的模型', code: 'STRATA_MODEL_NOT_RUNNING' } }
      return { config: { ...base, disableThinking: true }, model }
    }
    // 只有用户明确选择了 llama-server 的模型别名时才走 llama-server。
    if (
      base.llamaEnabled === true &&
      typeof requestedModel === 'string' &&
      requestedModel === llamaModelAlias(base)
    ) {
      if (signal?.aborted) {
        return {
          error: { message: '请求已取消', code: 'STRATA_MODEL_PREPARE_ABORTED' },
        }
      }
      const endpoint = await health(llamaBaseUrl(base))
      if (!endpoint.running) {
        return {
          error: {
            message: 'llama-server 尚未运行，请先在「本机 STRATA」设置页启动 llama-server',
            code: 'STRATA_LLAMA_NOT_RUNNING',
          },
        }
      }
      return {
        config: {
          ...base,
          baseUrl: llamaBaseUrl(base),
          contextWindow: Number(base.llamaContextSize) > 0 ? Number(base.llamaContextSize) : base.contextWindow,
        },
        model: llamaModelAlias(base),
      }
    }
    if (!base.manageEngine) {
      const live = await probe(base.baseUrl)
      const model = requestedModel || base.modelId || live?.[0]
      if (!model || !live?.includes(model)) return { error: {
        message: '所选模型尚未运行或已经切换，请在设置 → 本机 STRATA 加载模型后重新选择。', code: 'STRATA_MODEL_NOT_RUNNING',
      } }
      return { config: base, model }
    }
    let registry
    try {
      registry = loadRegistry(base)
    } catch {
      registry = undefined
    }
    const profile = registry === undefined ? undefined : findProfile(registry, requestedModel)
    if (profile === undefined) {
      const model =
        typeof requestedModel === 'string' && requestedModel !== ''
          ? requestedModel
          : base.modelId !== ''
            ? base.modelId
            : (await probeModels(base.baseUrl))?.[0]
      if (!model) return { error: { message: '请先加载本机模型。', code: 'STRATA_MODEL_NOT_RUNNING' } }
      return { config: base, model }
    }
    if (registry.activeId !== profile.id) {
      try {
        setActiveProfile(base, profile.id)
      } catch {
        /* 持久化失败时仍在内存里用本 profile 的配置，不阻塞请求 */
      }
      registry.activeId = profile.id
    }
    if (base.manageEngine === true) {
      if (signal?.aborted) {
        return {
          error: {
            message: '请求已取消，未启动引擎',
            code: 'STRATA_MODEL_PREPARE_ABORTED',
          },
        }
      }
      let status = engine.status()
      if (status.alive && status.profileId !== profile.id) {
        await engine.stop()
        status = engine.status()
      }
      if (status.phase === 'starting' && status.alive) {
        const ready = await engine.waitReady()
        if (!ready.ok) {
          return {
            error: {
              message: `模型 ${profile.label} 的引擎尚未就绪：${ready.error}`,
              code: 'STRATA_MODEL_START_FAILED',
            },
          }
        }
      } else if (!engine.alive) {
        const endpoint = await health(base.baseUrl)
        if (!endpoint.running) {
          const started = await engine.start()
          if (!started.ok) {
            return {
              error: {
                message: `启动模型 ${profile.label} 的引擎失败：${started.error}`,
                code: 'STRATA_MODEL_START_FAILED',
              },
            }
          }
        }
      }
    }
    return {
      config: configForProfile(base, profile),
      model: profile.modelName !== '' ? profile.modelName : profile.id,
    }
  }

  // image 解析：宿主的 image 块只带 attachment 引用，要换成 data URL 才能发
  // 给 OpenAI 兼容端点。服务必须每次现取（可能还没加载完），不能在这里固化。
  const resolveImage = (attachment) => {
    try {
      const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
      if (attachments === undefined) return undefined
      const hostPath = attachments.imageHostPath?.(attachment)
      if (typeof hostPath !== 'string' || hostPath === '') return undefined
      const { readFileSync, statSync } = nodeRequire('node:fs')
      if (statSync(hostPath).size > 8 * 1024 * 1024) return undefined
      const media = attachment.mediaType ?? 'image/png'
      return `data:${media};base64,${readFileSync(hostPath).toString('base64')}`
    } catch {
      return undefined
    }
  }

  const adapter = new StrataAdapter({
    getConfig: () => ({ ...config, resolveImage }),
    models,
    prepareRequest,
  })

  // ── provider 注册 ────────────────────────────────────────────────────────
  let registration
  const routes = () => (config.enabled ? [config.providerId] : [])

  const register = () => {
    // 初始注册不允许空数组（宿主抛 INVALID_ADAPTER），所以即便如此也先注册
    // 一个路由，随后再 replace 成空——后者是合法的。
    registration = ctx.llm.registerAdapter([config.providerId], adapter)
    ctx.llm.registerConfigurableProviders?.([
      {
        provider: config.providerId,
        displayName: config.displayName,
        settingsNs: ctx.fiber?.entry?.options?.id ?? name,
        settingsPath: [],
      },
    ])
    ctx.llm.registerModelDiscovery?.(ctx.fiber?.entry?.options?.id ?? name, async () => {
      const ids = await models()
      if (ids === undefined) return []
      return ids.map((id) => ({
        id,
        name: id,
        contextWindow:
          config.llamaEnabled === true && id === llamaModelAlias(config) && Number(config.llamaContextSize) > 0
            ? Number(config.llamaContextSize)
            : config.contextWindow,
        maxTokens: config.maxOutput,
        inputModalities: ['text'],
      }))
    })
    if (!config.enabled) registration.replace([])
  }
  register()

  // 首次读列表建立基线。加载插件时不能立即 replace 刚注册的路由：
  // replace 会广播 llm/adapters-updated，使宿主重新解析所有模型。
  ctx.effect(() => {
    let timer, misses = 0
    const schedule = () => {
      timer = setTimeout(poll, 5000)
      timer.unref?.()
    }
    const poll = async () => {
      const current = config
      try {
        if (!current.enabled || current.manageEngine || catalog === undefined) return
        const ids = await probe(current.baseUrl)
        if (lifetime.signal.aborted || current !== config) return
        // 一次超时不等于引擎退出，避免本机推理繁忙时反复撤销再发布模型。
        misses = ids === undefined ? misses + 1 : 0
        if (misses === 1) return
        const next = catalogKey(current, ids)
        if (next !== catalog) {
          registration.replace(routes())
          catalog = next
        }
      } catch (error) {
        if (!lifetime.signal.aborted) console.warn('[strata] catalog refresh failed', error?.message)
      } finally {
        if (!lifetime.signal.aborted) schedule()
      }
    }
    schedule()
    return () => { clearTimeout(timer); lifetime.abort() }
  })

  /** providerId 变了要整条重新注册（route key 是不可变的）。 */
  const reregister = () => {
    try {
      registration?.()
    } catch {
      /* 已释放 */
    }
    registration = undefined
    register()
  }

  // 设置页保存后：刷新配置快照。只有 providerId 真的变了才重注册。
  let lastProviderId = config.providerId
  let lastEnabled = config.enabled
  ctx.on('loader/volatile-update', () => {
    config = resolveConfig(entryConfig, dataDir)
    if (config.providerId !== lastProviderId) {
      lastProviderId = config.providerId
      reregister()
      return
    }
    if (config.enabled !== lastEnabled) {
      lastEnabled = config.enabled
      registration?.replace(routes())
    }
  })

  // ── 工具 ────────────────────────────────────────────────────────────────
  ctx.inject(['tools'], (toolsCtx) => mountTools(toolsCtx, { getConfig: () => config, engine, health, install, manager }))

  // ── HTTP 路由（设置页用它启停引擎、拉状态）──────────────────────────────
  //
  // 必须走 `ctx.inject(['webServer'], ...)` 子 fiber，**不能在 apply 里一次性
  // `ctx.get('webServer')`**。踩过的实际故障：apply 阶段 webServer 往往还没
  // 激活（loader 的 entry 是并发 settle 的），`ctx.get` 返回 undefined，路由
  // 被静默跳过 —— 设置页按钮点了永远「没反应」，而 /status 在自己端口上
  // 直接 404。宿主自己的 dsh-comfyui 也是这么处理的（lib/index.js:368-373
  // 注释：`loader entries settle concurrently, so reading the service here
  // would silently skip both mounts`）。
  //
  // 放进 inject 的只有这个子 fiber；插件顶层 inject 仍然只写 'llm'，所以
  // 无头组合（没有 web server）仍然能起来，只是少了设置页的启停能力。
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const webServer = webCtx.get('webServer')
      if (webServer === undefined) {
        logger.warn('webServer 子 fiber 里仍取不到服务，设置页的启停按钮与状态卡不会工作')
        return () => {}
      }
      const dispose = mountRoutes(webServer, { getConfig: () => config, engine, llama, health, install, manager })
      logger.info(
        '已挂载本机 STRATA 设置及模型管理路由',
      )
      return () => {
        try {
          dispose()
        } catch {
          /* 已释放 */
        }
      }
    }, 'dsh-strata-local: settings routes')
  })

  // ── 引擎自启 ────────────────────────────────────────────────────────────
  if (config.enabled && config.manageEngine && config.autoStart) {
    const existing = await probeModels(config.baseUrl)
    if (existing === undefined) {
      logger.info('autoStart 已开启且端点无响应，正在拉起引擎…')
      const result = await engine.start()
      if (result.ok) logger.info(`引擎已就绪（pid ${result.pid}，模型 ${result.models.join(', ')}）`)
      else logger.warn(`引擎自启失败：${result.error}`)
    } else {
      logger.info(`端点已有服务在响应（${existing.join(', ')}），跳过自启`)
    }
  }

  // ── 卸载时收尾 ──────────────────────────────────────────────────────────
  ctx.effect(() => () => {
    // 只在真的由我们托管时停引擎；用户自己起的那个不能碰。
    if (engine.alive) {
      logger.info('插件卸载，正在停止本插件托管的引擎进程')
      void engine.stop().catch(() => undefined)
    }
    if (llama.alive) {
      logger.info('插件卸载，正在停止本插件托管的 llama-server 进程')
      void llama.stop().catch(() => undefined)
    }
  })
}

// `node:fs` 在 ESM 里没有全局 require，已在顶部用 createRequire 建好 `nodeRequire`。

export default { apply, inject, name, Config }

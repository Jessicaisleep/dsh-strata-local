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

  /** 端点上的模型列表（缓存 3s：listModels 会被选择器频繁调用）。 */
  let modelsCache = { at: 0, ids: undefined }
  const models = async () => {
    if (config.llamaEnabled) return [llamaModelAlias(config)]
    // 已注册的模型档案优先：即使引擎没启动，模型选择器里也要能看到它们。
    try {
      const registry = loadRegistry(config)
      const profileIds = registry.profiles
        .filter((profile) => profile.available !== false)
        .map((profile) => profile.id)
      if (profileIds.length > 0) return profileIds
    } catch {
      /* registry 读失败时退回端点探测 */
    }
    const now = Date.now()
    if (modelsCache.ids !== undefined && now - modelsCache.at < 3000) return modelsCache.ids
    const ids = await probeModels(config.baseUrl)
    modelsCache = { at: now, ids }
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
    if (base.llamaEnabled) {
      if (base.manageEngine === true) {
        if (signal?.aborted) {
          return {
            error: {
              message: '请求已取消，未启动 llama-server',
              code: 'STRATA_MODEL_PREPARE_ABORTED',
            },
          }
        }
        const status = llama.status()
        if (status.alive && status.phase === 'starting') {
          const ready = await llama.waitReady()
          if (!ready.ok) {
            return {
              error: {
                message: `llama-server 尚未就绪：${ready.error}`,
                code: 'STRATA_MODEL_START_FAILED',
              },
            }
          }
        } else if (!llama.alive) {
          const endpoint = await health(llamaBaseUrl(base))
          if (!endpoint.running) {
            const started = await llama.start()
            if (!started.ok) {
              return {
                error: {
                  message: `启动 llama-server 失败：${started.error}`,
                  code: 'STRATA_MODEL_START_FAILED',
                },
              }
            }
          }
        }
      }
      return {
        config: { ...base, baseUrl: llamaBaseUrl(base) },
        model: llamaModelAlias(base),
      }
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
            : 'qwen4-35b-a3b-ud-q4_k_m'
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
    getConfig: () => ({
      ...config,
      baseUrl: config.llamaEnabled ? llamaBaseUrl(config) : config.baseUrl,
      resolveImage,
    }),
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
          config.llamaEnabled && Number(config.llamaContextSize) > 0
            ? Number(config.llamaContextSize)
            : config.contextWindow,
        maxTokens: config.maxOutput,
        inputModalities: ['text'],
      }))
    })
    if (!config.enabled) registration.replace([])
  }
  register()

  /** providerId 变了要整条重新注册（route key 是不可变的）。 */
  const reregister = () => {
    try {
      registration?.()
    } catch {
      /* 已释放 */
    }
    registration = undefined
    modelsCache = { at: 0, ids: undefined }
    register()
  }

  // 设置页保存后：刷新配置快照。只有 providerId 真的变了才重注册。
  let lastProviderId = config.providerId
  let lastEnabled = config.enabled
  ctx.on('loader/volatile-update', () => {
    config = resolveConfig(entryConfig, dataDir)
    modelsCache = { at: 0, ids: undefined }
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
  ctx.inject(['tools'], (toolsCtx) => mountTools(toolsCtx, { getConfig: () => config, engine, health, install }))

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
      const dispose = mountRoutes(webServer, { getConfig: () => config, engine, llama, health, install })
      logger.info(
        `已挂载 17 条设置页路由（/strata-local/status|start|stop|env/info|env/scan|env/options|env/download|env/download/status|models|models/scan|models/active|models/params|llama/info|llama/scan|llama/status|llama/start|llama/stop）`,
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
    const activeBaseUrl = config.llamaEnabled ? llamaBaseUrl(config) : config.baseUrl
    const existing = await probeModels(activeBaseUrl)
    if (existing === undefined) {
      logger.info(
        config.llamaEnabled
          ? 'autoStart 已开启且端点无响应，正在拉起 llama-server…'
          : 'autoStart 已开启且端点无响应，正在拉起引擎…',
      )
      const result = config.llamaEnabled ? await llama.start() : await engine.start()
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

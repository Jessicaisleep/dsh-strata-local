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

  const engine = new EngineHost(() => config, logger)

  /** 端点上的模型列表（缓存 3s：listModels 会被选择器频繁调用）。 */
  let modelsCache = { at: 0, ids: undefined }
  const models = async () => {
    const now = Date.now()
    if (modelsCache.ids !== undefined && now - modelsCache.at < 3000) return modelsCache.ids
    const ids = await probeModels(config.baseUrl)
    modelsCache = { at: now, ids }
    return ids
  }

  /** 端点健康快照（不走缓存，面板要真实读数）。 */
  const health = async (baseUrl) => snapshot(baseUrl)
  const install = (root) => inspectInstall(root)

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
        contextWindow: config.contextWindow,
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
      const dispose = mountRoutes(webServer, { getConfig: () => config, engine, health, install })
      logger.info(
        `已挂载 8 条设置页路由（/strata-local/status|start|stop|env/info|env/scan|env/options|env/download|env/download/status）`,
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
  })
}

// `node:fs` 在 ESM 里没有全局 require，已在顶部用 createRequire 建好 `nodeRequire`。

export default { apply, inject, name, Config }

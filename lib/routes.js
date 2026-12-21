/**
 * 同源 HTTP 路由：设置页的「启动 / 停止 / 状态」按钮走这里。
 *
 * 为什么单独开 HTTP 而不复用工具：
 *   - 设置页是浏览器端，拿不到主进程的工具注册表；
 *   - 启停需要**即时反馈**（按钮按下就变灰），而工具调用要排进对话回合。
 *
 * 安全边界（三条都要守住）：
 *   1. 只接受同源请求：校验 `Origin`/`Sec-Fetch-Site`，缺 Origin 时退化为
 *      校验 Host 是否为回环地址。这条挡的是别处的网页用 no-cors 发 POST。
 *   2. 只认 POST 做动作、GET 做读取，其它方法 405。
 *   3. 不暴露任何凭据（端点地址、pid、日志尾都不含密钥）。
 */

import {
  FEED_URL,
  currentPlatform,
  getDownloadJob,
  listOptions,
  scanEnvironment,
  startInstall,
} from './strataEnv.js'
import {
  registerCandidates,
  registryInfo,
  scanModelConfigs,
  setActiveProfile,
  updateProfileParams,
} from './modelProfiles.js'
import { llamaBaseUrl, scanLlamaEnvironment } from './llamaServer.js'

const ROUTE_PREFIX = '/strata-local'

function json(response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

function methodIs(request, method) {
  return String(request.method ?? '').toUpperCase() === method
}

function envError(response, error, fallbackStatus = 500) {
  const status = Number.isInteger(error?.status) ? error.status : fallbackStatus
  json(response, status, { error: error instanceof Error ? error.message : String(error) })
}

function queryRoot(request, fallback) {
  try {
    const url = new URL(String(request.url ?? '/'), 'http://localhost')
    const root = url.searchParams.get('root')
    return root !== null && root.trim() !== '' ? root.trim() : fallback
  } catch {
    return fallback
  }
}

/**
 * 同源校验。
 *
 * `Sec-Fetch-Site: same-origin` 是现代浏览器一定会带的；缺它（老浏览器、
 * 或不是浏览器发来的请求）时退回看 Origin 与 Host 是否同源，再退一步只
 * 允许回环 Host —— 本地引擎控制面板本来就只该给本机浏览器用。
 */
function sameOrigin(request) {
  const site = request.headers['sec-fetch-site']
  if (typeof site === 'string') return site === 'same-origin' || site === 'none'

  const origin = request.headers.origin
  const host = request.headers.host
  if (typeof origin === 'string' && origin !== '') {
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }
  if (typeof host === 'string' && host !== '') {
    const name = host.split(':')[0]
    return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
  }
  return false
}

async function readJsonBody(request, limit = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) return undefined
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * @param webServer 宿主 webServer 服务（可选服务，由调用方现取）
 * @param runtime { getConfig, engine, health, install }
 */
export function mountRoutes(webServer, runtime) {
  const disposers = []

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/status`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const config = runtime.getConfig()
        const useLlama = config.llamaEnabled && runtime.llama !== undefined
        const endpoint = await runtime.health(useLlama ? llamaBaseUrl(config) : config.baseUrl)
        json(response, 200, {
          backend: useLlama ? 'llama-server' : 'strata',
          endpoint,
          managed: useLlama ? runtime.llama.status() : runtime.engine.status(),
          installation: runtime.install(config.strataRoot),
          enabled: config.enabled,
          manageEngine: config.manageEngine,
          llamaEnabled: config.llamaEnabled,
        })
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/start`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = (await readJsonBody(request)) ?? {}
        const config = runtime.getConfig()
        if (config.llamaEnabled && runtime.llama !== undefined) {
          const llama = runtime.llama
          if (body.wait !== true) {
            const scan = scanLlamaEnvironment(config)
            if (!scan.ok) {
              json(response, 409, {
                ok: false,
                error: `llama-server 环境不完整：${scan.missingItems.map((item) => item.label).join('、')}`,
                scan,
              })
              return
            }
            const existing = await runtime.health(llamaBaseUrl(config))
            if (existing.running) {
              json(response, 409, { ok: false, error: '端点已有服务在响应，不会重复启动', endpoint: existing })
              return
            }
            const managed = llama.status()
            if (managed.alive) {
              json(response, 409, { ok: false, error: `llama-server 正在由本插件托管（pid ${managed.pid}）`, managed })
              return
            }
            llama.startInBackground()
            json(response, 202, {
              ok: true,
              started: true,
              waited: false,
              message: '已发起 llama-server 启动，进程正在预热；状态卡会自动刷新',
            })
            return
          }
          const result = await llama.start()
          json(response, result.ok ? 200 : 409, result)
          return
        }
        if (!config.manageEngine) {
          json(response, 409, { error: 'manageEngine 已关闭，本插件不会托管引擎进程' })
          return
        }
        // 默认就是「按下即返回」：等端口就绪最长可以是 startupWaitSeconds（默认
        // 180s），同步等会让按钮看起来完全没反应，而且前端请求会先超时。
        // 启动进度改由前端轮询 /status 上的 phase 字段呈现。
        // 只有显式传 wait:true 才同步等待（给脚本/工具用）。
        if (body.wait !== true) {
          const existing = await runtime.health(config.baseUrl)
          if (existing.running) {
            json(response, 409, { error: '端点已有服务在响应，不会重复启动', endpoint: existing })
            return
          }
          const managed = runtime.engine.status()
          if (managed.alive) {
            json(response, 409, { error: `引擎正在由本插件托管（pid ${managed.pid}）`, managed })
            return
          }
          runtime.engine.startInBackground()
          json(response, 202, { ok: true, started: true, waited: false, message: '已发起启动，进程正在预热；状态卡会自动刷新' })
          return
        }
        const result = await runtime.engine.start()
        json(response, result.ok ? 200 : 409, result)
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/stop`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const config = runtime.getConfig()
        const result =
          config.llamaEnabled && runtime.llama !== undefined
            ? await runtime.llama.stop()
            : await runtime.engine.stop()
        json(response, result.ok ? 200 : 409, result)
      },
    }),
  )

  // ── 启动环境检查与官方引擎下载 ───────────────────────────────────────────
  //
  // 这组路由只做本地扫描与官方 feed 的下载/解压/校验，不启动 STRATA 进程、
  // 不加载模型，也不触碰现有引擎目录。
  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/env/info`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        try {
          const config = runtime.getConfig()
          const modelDir =
            typeof config.dataDir === 'string' && config.dataDir !== ''
              ? registryInfo(config).modelDir
              : typeof config.modelDir === 'string'
                ? config.modelDir
                : ''
          json(response, 200, {
            defaultRoot: config.strataRoot,
            modelDir,
            platform: process.platform,
            platformKey: currentPlatform(),
            feedUrl: FEED_URL,
            downloadRootWritable: true,
          })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/env/scan`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
          json(response, 400, { error: '请求体必须是 JSON 对象' })
          return
        }
        const config = runtime.getConfig()
        const root =
          typeof body.root === 'string' && body.root.trim() !== ''
            ? body.root.trim()
            : config.strataRoot
        try {
          json(response, 200, scanEnvironment(root))
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/env/options`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const root = queryRoot(request, runtime.getConfig().strataRoot)
        try {
          json(response, 200, await listOptions(root))
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/env/download`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (
          body === undefined ||
          body === null ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          typeof body.root !== 'string' ||
          body.root.trim() === ''
        ) {
          json(response, 400, { error: '需要 { root, selections } JSON 请求体' })
          return
        }
        try {
          const job = await startInstall({
            root: body.root.trim(),
            selections: body.selections,
          })
          json(response, 202, { ok: true, job })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/env/download/status`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        json(response, 200, { job: getDownloadJob() })
      },
    }),
  )

  // ── 引擎支持的模型档案（每模型独立参数）────────────────────────────────
  //
  // 只读取 configs/*.json 并检查模型文件是否存在，不加载模型、不启动引擎。
  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/models`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        try {
          json(response, 200, { ok: true, ...registryInfo(runtime.getConfig()) })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/models/scan`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
          json(response, 400, { error: '请求体必须是 JSON 对象' })
          return
        }
        const config = runtime.getConfig()
        const root =
          typeof body.root === 'string' && body.root.trim() !== '' ? body.root.trim() : config.strataRoot
        const modelDir = typeof body.modelDir === 'string' ? body.modelDir.trim() : ''
        try {
          const scan = scanModelConfigs(root, modelDir)
          const registration = registerCandidates(config, { modelDir, candidates: scan.matched })
          json(response, 200, {
            ok: true,
            ...scan,
            added: registration.added,
            updated: registration.updated,
            ...registryInfo(config),
          })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/models/active`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (
          body === undefined ||
          body === null ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          typeof body.id !== 'string' ||
          body.id.trim() === ''
        ) {
          json(response, 400, { error: '需要 { id } JSON 请求体' })
          return
        }
        try {
          const config = runtime.getConfig()
          setActiveProfile(config, body.id.trim())
          json(response, 200, { ok: true, ...registryInfo(config) })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/models/params`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (
          body === undefined ||
          body === null ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          typeof body.id !== 'string' ||
          body.id.trim() === '' ||
          body.params === null ||
          typeof body.params !== 'object' ||
          Array.isArray(body.params)
        ) {
          json(response, 400, { error: '需要 { id, params } JSON 请求体' })
          return
        }
        try {
          const config = runtime.getConfig()
          const result = updateProfileParams(config, body.id.trim(), body.params)
          json(response, 200, {
            ok: true,
            profile: result.profile,
            changed: result.changed,
            ...registryInfo(config),
          })
        } catch (error) {
          envError(response, error)
        }
      },
    }),
  )

  // ── llama-server 可选接入：环境检测与启停 ───────────────────────────────
  //
  // 检测只做文件存在性检查，不加载模型；启动只在用户明确点击时发生，
  // 并且只管理本插件自己拉起的子进程。
  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/llama/info`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const config = runtime.getConfig()
        json(response, 200, {
          enabled: config.llamaEnabled === true,
          serverPath: config.llamaServerPath,
          modelPath: config.llamaModelPath,
          draftPath: config.llamaDraftPath,
          draftType: config.llamaDraftType,
          draftMax: config.llamaDraftMax,
          port: config.llamaPort,
          contextSize: config.llamaContextSize,
          alias: config.llamaAlias,
          baseUrl: llamaBaseUrl(config),
        })
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/llama/scan`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const body = await readJsonBody(request)
        if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
          json(response, 400, { error: '请求体必须是 JSON 对象' })
          return
        }
        const config = runtime.getConfig()
        const scanConfig = {
          ...config,
          ...(typeof body.serverPath === 'string' ? { llamaServerPath: body.serverPath.trim() } : {}),
          ...(typeof body.modelPath === 'string' ? { llamaModelPath: body.modelPath.trim() } : {}),
          ...(typeof body.draftPath === 'string' ? { llamaDraftPath: body.draftPath.trim() } : {}),
          ...(typeof body.draftType === 'string' ? { llamaDraftType: body.draftType.trim() } : {}),
          ...(Number.isFinite(Number(body.port)) ? { llamaPort: Number(body.port) } : {}),
          ...(typeof body.alias === 'string' ? { llamaAlias: body.alias.trim() } : {}),
        }
        json(response, 200, { ok: true, ...scanLlamaEnvironment(scanConfig) })
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/llama/status`,
      handler: async (request, response) => {
        if (!methodIs(request, 'GET')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const config = runtime.getConfig()
        const llama = runtime.llama
        const endpoint = await runtime.health(llamaBaseUrl(config))
        json(response, 200, {
          ok: true,
          enabled: config.llamaEnabled === true,
          baseUrl: llamaBaseUrl(config),
          alias: config.llamaAlias,
          endpoint,
          managed: llama === undefined ? null : llama.status(),
          scan: scanLlamaEnvironment(config),
        })
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/llama/start`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const config = runtime.getConfig()
        const llama = runtime.llama
        if (llama === undefined) {
          json(response, 500, { ok: false, error: 'llama-server 托管未初始化' })
          return
        }
        if (!config.llamaEnabled) {
          json(response, 409, { ok: false, error: '请先在设置中开启 llama-server 接入' })
          return
        }
        const body = (await readJsonBody(request)) ?? {}
        const scan = scanLlamaEnvironment(config)
        if (!scan.ok) {
          json(response, 409, {
            ok: false,
            error: `llama-server 环境不完整：${scan.missingItems.map((item) => item.label).join('、')}`,
            scan,
          })
          return
        }
        if (body.wait !== true) {
          const existing = await runtime.health(llamaBaseUrl(config))
          if (existing.running) {
            json(response, 409, {
              ok: false,
              error: '端口上已有服务在响应，不会重复启动',
              endpoint: existing,
            })
            return
          }
          const managed = llama.status()
          if (managed.alive) {
            json(response, 409, {
              ok: false,
              error: `llama-server 正在由本插件托管（pid ${managed.pid}）`,
              managed,
            })
            return
          }
          llama.startInBackground()
          json(response, 202, {
            ok: true,
            started: true,
            waited: false,
            message: '已发起 llama-server 启动，进程正在预热；状态卡会自动刷新',
          })
          return
        }
        const result = await llama.start()
        json(response, result.ok ? 200 : 409, result)
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/llama/stop`,
      handler: async (request, response) => {
        if (!methodIs(request, 'POST')) {
          json(response, 405, { error: 'method not allowed' })
          return
        }
        if (!sameOrigin(request)) {
          json(response, 403, { error: 'cross-origin request refused' })
          return
        }
        const llama = runtime.llama
        if (llama === undefined) {
          json(response, 500, { ok: false, error: 'llama-server 托管未初始化' })
          return
        }
        const result = await llama.stop()
        json(response, result.ok ? 200 : 409, result)
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* 已经释放 */
      }
    }
  }
}

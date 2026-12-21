/**
 * dsh-strata-local 的配置面。
 *
 * 设计要点（都是从宿主实测里学到的硬约束，别改）：
 *
 * 1. `Config` 是 schemastery schema，宿主 Loader 用它校验 cordis.patch.yml /
 *    设置页写回的配置，并顺带生成设置页表单。字段必须标 `.volatile()`，
 *    否则设置页写进去不会热生效（宿主的 `loader/volatile-update` 只重建
 *    volatile 字段的快照）。
 *
 * 2. 宿主的硬限制：`volatile fields require a fixed object path without an
 *    enclosing volatile field`。所以这里是**扁平对象**，不允许嵌套对象再标
 *    volatile，也不允许数组字段（数组只能拆成多个独立标量）。
 *
 * 3. schemastery 在符号链接安装的插件里可能解析不到（Node 按真实路径解析
 *    import.meta.url，从 E:\DSHWORK\... 往上找不到 @deepseek-ai/schemastery）。
 *    这里用 createRequire 双路探测，拿不到就让 `Config = undefined`：宿主
 *    跳过设置页表单，但 patch 里的值照样能用，`resolveConfig` 兜底。
 */

let z
try {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  try {
    z = require('@deepseek-ai/schemastery')
  } catch {
    z = undefined
    const { join } = await import('node:path')
    const { readdirSync } = await import('node:fs')
    const home = process.env.DSH_HOME
    if (home !== undefined && home !== '') {
      const profiles = join(home, 'profiles')
      let names = []
      try {
        names = readdirSync(profiles)
      } catch {
        names = []
      }
      for (const name of names) {
        try {
          const probe = createRequire(join(profiles, name, 'node_modules', '_probe.js'))
          z = probe('@deepseek-ai/schemastery')
          break
        } catch {
          /* 这个 profile 没有，继续找下一个 */
        }
      }
    }
  }
} catch {
  z = undefined
}

/** 默认引擎目录（与本机 STRATA 安装位置一致）。 */
export const DEFAULT_ROOT = 'D:\\AI\\strata'
export const DEFAULT_LLAMA_SERVER = 'D:\\AI\\llama\\llama-server.exe'
export const DEFAULT_LLAMA_MODEL =
  'D:\\AI\\models\\Gemma4-26B-A4B-RPBizkit-v2\\RPBizkit-Gemma4-v2-26B-A4B.Q4_K_M.gguf'
export const DEFAULT_LLAMA_DRAFT =
  'D:\\AI\\models\\Gemma4-26B-A4B-RPBizkit-v2\\mtp\\oneiron-gemma-4-26B-A4B-it-mtp-v1-fresh-astra.gguf'

export const Config =
  z === undefined
    ? undefined
    : z.object({
        /** 总开关：关掉后不再注册 provider、不再暴露工具、不再托管引擎。 */
        enabled: z.boolean().default(true).volatile(),

        // ── 接入面 ──────────────────────────────────────────────────────
        /** provider 路由名，会出现在 DSH 的模型列表里（形如 strata/<model>）。 */
        providerId: z.string().default('strata').volatile(),
        /** 展示名（选择器里看到的名字）。 */
        displayName: z.string().default('本机 STRATA').volatile(),
        /** 引擎的 OpenAI 兼容端点根地址。 */
        baseUrl: z.string().default('http://127.0.0.1:8086').volatile(),
        /** 固定模型 id；留空表示从 /v1/models 自动读取第一个。 */
        modelId: z.string().default('').volatile(),
        /** 声明给宿主的上下文窗口（token）。宿主用它做预算与压缩判断。 */
        contextWindow: z.number().step(1).min(1024).default(131072).volatile(),
        /** 单次回复的最大输出 token。 */
        maxOutput: z.number().step(1).min(256).default(8192).volatile(),
        /** 流式读取的空闲超时（毫秒）。超时即中断，避免本地引擎卡死拖住整轮。 */
        streamIdleTimeoutMs: z.number().step(1000).min(10000).default(300000).volatile(),

        // ── 引擎托管 ────────────────────────────────────────────────────
        /** 允许插件自己拉起引擎进程。关掉就只做纯客户端（引擎得自己起）。 */
        manageEngine: z.boolean().default(true).volatile(),
        /** 插件加载时自动启动引擎（若探测不到已在运行）。 */
        autoStart: z.boolean().default(false).volatile(),
        /** STRATA 安装根目录。 */
        strataRoot: z.string().default(DEFAULT_ROOT).volatile(),
        /** 模型文件夹位置（用于自动扫描匹配的引擎支持模型；只扫描，不加载）。 */
        modelDir: z.string().default('').volatile(),
        /** 要加载的 config json；留空表示 <strataRoot>/configs/ 下自动挑一个。 */
        configFile: z.string().default('').volatile(),
        /** 引擎端口；与 baseUrl 不一致时以 baseUrl 为准做探测，端口只用于启动参数。 */
        port: z.number().step(1).min(1).max(65535).default(8086).volatile(),
        /** 启动后等待端口就绪的最长秒数。 */
        startupWaitSeconds: z.number().step(1).min(5).default(180).volatile(),
        /** 停止时用 /F 强杀（引擎不响应正常退出的情况）。 */
        forceKill: z.boolean().default(true).volatile(),

        // ── llama-server 可选接入（独立于 STRATA 引擎托管）─────────────────
        /** 开启后在 DSH 模型列表里额外提供 llama-server 模型；不替换 STRATA 引擎。 */
        llamaEnabled: z.boolean().default(false).volatile(),
        /** llama-server.exe 路径。 */
        llamaServerPath: z.string().default(DEFAULT_LLAMA_SERVER).volatile(),
        /** 要加载的 GGUF 模型路径。 */
        llamaModelPath: z.string().default(DEFAULT_LLAMA_MODEL).volatile(),
        /** MTP / DFlash 草稿模型路径；留空表示不用投机解码。 */
        llamaDraftPath: z.string().default(DEFAULT_LLAMA_DRAFT).volatile(),
        /** 投机解码方式：draft-mtp / draft-dflash2 / none。 */
        llamaDraftType: z.string().default('draft-mtp').volatile(),
        /** MTP 草稿最大 token 数。 */
        llamaDraftMax: z.number().step(1).min(0).max(16).default(4).volatile(),
        /** llama-server 监听端口（只监听 127.0.0.1）。 */
        llamaPort: z.number().step(1).min(1).max(65535).default(9931).volatile(),
        /** llama-server 上下文大小；0 表示用其默认。 */
        llamaContextSize: z.number().step(1024).min(0).default(8192).volatile(),
        /** 模型别名（/v1/models 中出现的 model id）；留空取模型文件名。 */
        llamaAlias: z.string().default('gemma4-rpbizkit-26b').volatile(),
        /** 追加给 llama-server 的参数（空格分隔，默认启 Jinja 模板与全层 flash attention）。 */
        llamaExtraArgs: z.string().default('--jinja -fa on').volatile(),

        // ── 推理参数（随每次请求带给引擎）──────────────────────────────
        /** 采样温度；留空则不发送该字段，用引擎自身配置。 */
        temperature: z.number().min(0).max(2).default(0.7).volatile(),
        /** top_p；留空不发送。 */
        topP: z.number().min(0).max(1).default(1).volatile(),
        /** 是否把引擎返回的 reasoning_content 作为推理块喂给宿主。 */
        exposeReasoning: z.boolean().default(true).volatile(),
        /** 是否把引擎的 thinking 关掉（chat_template_kwargs.enable_thinking=false）。 */
        disableThinking: z.boolean().default(false).volatile(),

        // ── 采样参数（引擎支持的全套，随每次请求带给引擎）──────────────
        /** top_k；0 表示不发送该字段。 */
        topK: z.number().step(1).min(0).max(200).default(0).volatile(),
        /** min_p；0 表示不发送（等价于关闭）。 */
        minP: z.number().min(0).max(1).default(0).volatile(),
        /** presence_penalty；0 不发送。 */
        presencePenalty: z.number().min(-2).max(2).default(0).volatile(),
        /** frequency_penalty；0 不发送。 */
        frequencyPenalty: z.number().min(-2).max(2).default(0).volatile(),
        /** repeat_penalty；1 表示不发送（等价于关闭）。 */
        repeatPenalty: z.number().min(0.5).max(2).default(1).volatile(),
        /** 随机种子；-1 表示每次随机（不发送该字段）。 */
        seed: z.number().step(1).min(-1).default(-1).volatile(),
        /** 停止串，逗号分隔；空表示不发送。 */
        stopSequences: z.string().default('').volatile(),

        // ── 引擎启动参数（映射到 server.py 的命令行开关）────────────────
        /** 监听地址：127.0.0.1 仅本机；0.0.0.0 允许局域网（需配 apiKey）。 */
        host: z.string().default('127.0.0.1').volatile(),
        /** 并发槽位数；0 表示用引擎配置里的值（不传 --parallel）。 */
        parallel: z.number().step(1).min(0).max(64).default(0).volatile(),
        /** 排队上限；-1 表示不传（用引擎默认），0 表示拒绝过载。 */
        maxQueue: z.number().step(1).min(-1).max(1000).default(-1).volatile(),
        /** 排队首轮最长等待秒数；0 表示不传（引擎默认关闭）。 */
        queueTimeoutSeconds: z.number().step(1).min(0).max(600).default(0).volatile(),
        /** 启动时不加载模型，首个请求才加载（省显存）。 */
        lazy: z.boolean().default(false).volatile(),
        /** 空闲多少秒后卸载模型让出显存；0 表示永不卸载。 */
        idleUnloadSeconds: z.number().step(1).min(0).max(86400).default(0).volatile(),
        /** 仅在空闲显存不少于该值时才加载模型；0 表示总是加载。 */
        minFreeVramMib: z.number().step(1).min(0).default(0).volatile(),
        /** 拒绝 'model' 不是已加载模型（或别名）的请求。 */
        strictModel: z.boolean().default(false).volatile(),
        /** 开启 /api-monitor：在内存里留最近 100 次请求的提示与回答。 */
        apiMonitor: z.boolean().default(false).volatile(),
        /** 提示 + max_tokens 超出上下文时，压缩 max_tokens 而不是回 400。 */
        fitMaxTokens: z.boolean().default(true).volatile(),
        /** 不抓取远程图片、不起 MCP 子进程。 */
        offline: z.boolean().default(false).volatile(),
        /** 会话槽位存取目录（启用 POST /slots/0?action=save|restore）。 */
        slotSavePath: z.string().default('').volatile(),
        /** 直连单遍：非思考请求按 loop_passes=1 跑。 */
        loopDirectT1: z.boolean().default(false).volatile(),
        /** 追加给 server.py 的其它命令行参数（空格分隔，支持双引号）。 */
        extraArgs: z.string().default('').volatile(),

        // ── 引擎参数（写进派生 config json 的 args，重启引擎才生效）──────
        //
        // 这些不是 server.py 的开关，而是 strata-q4-lite.exe 的开关。server.py
        // 只是把 config json 里的 args 原样转发，所以插件必须自己生成一份
        // 派生配置（见 lib/engineConfig.js）。
        //
        // 默认值统一用「不动」哨兵，任何一项被用户改过才会写进副本 ——
        // 这样默认行为与手写 config 完全一致，不会悄悄改掉他的调优结果。
        /** KV cache 精度：'' 不动 / fp16 / int8 / q4_0 / fp8 / k8v4。 */
        engineKv: z.string().default('').volatile(),
        /** 上下文长度（token）；0 不动。 */
        engineMaxContext: z.number().step(1024).min(0).default(0).volatile(),
        /** KV 驻留 token 数；0 不动。 */
        engineKvResident: z.number().step(1024).min(0).default(0).volatile(),
        /** prefill 分块：'' 不动 / auto / 数字 / auto:32768 之类。 */
        enginePrefill: z.string().default('').volatile(),
        /** prompt cache 槽位数；-1 不动。 */
        enginePromptCache: z.number().step(1).min(-1).default(-1).volatile(),
        /** 专家缓存容量：'' 不动 / auto / 数字。 */
        engineExpertCache: z.string().default('').volatile(),
        /** 投机解码窗口；-1 不动。 */
        engineSpec: z.number().step(1).min(-1).max(16).default(-1).volatile(),
        /** draft 置信阈值；0 不动。 */
        engineDraftConf: z.number().min(0).max(1).default(0).volatile(),
        /** draft 上限；0 不动。 */
        engineDraftCap: z.number().step(1).min(0).max(16).default(0).volatile(),
        /** 显存保留（MiB）；-1 不动。 */
        engineVramReserveMib: z.number().step(1).min(-1).default(-1).volatile(),
        /** 专家存放：'' 不动 / resident（RAM 副本）/ mmap（系统页缓存）。 */
        engineExpertPlacement: z.string().default('').volatile(),
        /** 视觉通道：'' 不动 / on / off。 */
        engineVision: z.string().default('').volatile(),
        /** 投机解码方式：'' 不动 / mtp / dflash2 / auto / none。 */
        engineDraft: z.string().default('').volatile(),
        /** RoPE 缩放方式：'' 不动 / none / linear / yarn。 */
        engineRopeScaling: z.string().default('').volatile(),
        /** RoPE 缩放倍率；0 不动。 */
        engineRopeScale: z.number().min(0).default(0).volatile(),
        /** loop 遍数；0 不动。 */
        engineLoopPasses: z.number().step(1).min(0).max(8).default(0).volatile(),
        /** 批大小；0 不动。 */
        engineBatch: z.number().step(1).min(0).default(0).volatile(),
        /** 并行槽（引擎侧 --slots）；1 表示不动。 */
        engineSlots: z.number().step(1).min(1).max(8).default(1).volatile(),
        /** 引擎采样温度；-1 不动。 */
        engineTemperature: z.number().min(-1).max(2).default(-1).volatile(),
        /** 引擎 top_p；0 不动。 */
        engineTopP: z.number().min(0).max(1).default(0).volatile(),
        /** 引擎 top_k；0 不动。 */
        engineTopK: z.number().step(1).min(0).max(200).default(0).volatile(),
        /** 引擎 min_p；0 不动。 */
        engineMinP: z.number().min(0).max(1).default(0).volatile(),
        /** 引擎 repeat_penalty；0 不动。 */
        engineRepeatPenalty: z.number().min(0).max(2).default(0).volatile(),
        /** 引擎随机种子；-2 不动（-1 是合法值，表示每次随机）。 */
        engineSeed: z.number().step(1).min(-2).default(-2).volatile(),
        /** 追加给引擎本身的参数（写进 config json 的 args 末尾）。 */
        engineExtraArgs: z.string().default('').volatile(),
      })

/**
 * 把「可能在设置页被改过的配置」归一成纯对象。
 *
 * 宿主交过来的可能是 schemastery 的 ref 对象（有 `.get()`），也可能是普通
 * 对象（旧宿主或 patch 直填）。两者都要能读。
 */
function read(source, key, fallback) {
  if (source === undefined || source === null) return fallback
  let value
  if (typeof source.get === 'function') {
    value = source[key]
    if (value !== undefined && value !== null && typeof value.get === 'function') value = value.get()
  } else {
    value = source[key]
  }
  return value === undefined || value === null ? fallback : value
}

function num(source, key, fallback) {
  const value = read(source, key, fallback)
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function str(source, key, fallback) {
  const value = read(source, key, fallback)
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return trimmed === '' ? fallback : trimmed
}

function bool(source, key, fallback) {
  const value = read(source, key, fallback)
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 归一化后的配置（每次读都是新对象；调用方按键取值即可）。
 *
 * `dataDir` 由调用方注入（DSH_HOME 下的插件数据目录），不放 schemastery，
 * 因为它不该出现在设置页里被用户改。
 */
export function resolveConfig(source, dataDir) {
  const baseUrlRaw = str(source, 'baseUrl', 'http://127.0.0.1:8086').replace(/\/+$/, '')
  const port = num(source, 'port', 8086)
  // baseUrl 没写端口时按 port 补，避免两处配置各说各话。
  const baseUrl = /^https?:\/\/[^/]+:\d+/.test(baseUrlRaw)
    ? baseUrlRaw
    : baseUrlRaw.replace(/^(https?:\/\/[^/:]+)/, `$1:${port}`)

  return {
    enabled: bool(source, 'enabled', true),

    providerId: str(source, 'providerId', 'strata'),
    displayName: str(source, 'displayName', '本机 STRATA'),
    baseUrl,
    modelId: str(source, 'modelId', ''),
    contextWindow: Math.max(1024, num(source, 'contextWindow', 131072)),
    maxOutput: Math.max(256, num(source, 'maxOutput', 8192)),
    streamIdleTimeoutMs: Math.max(10000, num(source, 'streamIdleTimeoutMs', 300000)),

    manageEngine: bool(source, 'manageEngine', true),
    autoStart: bool(source, 'autoStart', false),
  strataRoot: str(source, 'strataRoot', DEFAULT_ROOT),
  modelDir: str(source, 'modelDir', ''),
  configFile: str(source, 'configFile', ''),
    port,
    startupWaitSeconds: Math.max(5, num(source, 'startupWaitSeconds', 180)),
    forceKill: bool(source, 'forceKill', true),

    llamaEnabled: bool(source, 'llamaEnabled', false),
    llamaServerPath: str(source, 'llamaServerPath', DEFAULT_LLAMA_SERVER),
    llamaModelPath: str(source, 'llamaModelPath', DEFAULT_LLAMA_MODEL),
    llamaDraftPath:
      typeof source?.llamaDraftPath === 'string' ? source.llamaDraftPath.trim() : DEFAULT_LLAMA_DRAFT,
    llamaDraftType: str(source, 'llamaDraftType', 'draft-mtp'),
    llamaDraftMax: Math.min(16, Math.max(0, num(source, 'llamaDraftMax', 4))),
    llamaPort: Math.min(65535, Math.max(1, num(source, 'llamaPort', 9931))),
    llamaContextSize: Math.max(0, num(source, 'llamaContextSize', 8192)),
    llamaAlias: typeof source?.llamaAlias === 'string' ? source.llamaAlias.trim() : 'gemma4-rpbizkit-26b',
    llamaExtraArgs:
      typeof source?.llamaExtraArgs === 'string' ? source.llamaExtraArgs : '--jinja -fa on',

    temperature: num(source, 'temperature', 0.7),
    topP: num(source, 'topP', 1),
    exposeReasoning: bool(source, 'exposeReasoning', true),
    disableThinking: bool(source, 'disableThinking', false),

    topK: num(source, 'topK', 0),
    minP: num(source, 'minP', 0),
    presencePenalty: num(source, 'presencePenalty', 0),
    frequencyPenalty: num(source, 'frequencyPenalty', 0),
    repeatPenalty: num(source, 'repeatPenalty', 1),
    seed: num(source, 'seed', -1),
    stopSequences: str(source, 'stopSequences', ''),

    host: str(source, 'host', '127.0.0.1'),
    parallel: num(source, 'parallel', 0),
    maxQueue: num(source, 'maxQueue', -1),
    queueTimeoutSeconds: num(source, 'queueTimeoutSeconds', 0),
    lazy: bool(source, 'lazy', false),
    idleUnloadSeconds: num(source, 'idleUnloadSeconds', 0),
    minFreeVramMib: num(source, 'minFreeVramMib', 0),
    strictModel: bool(source, 'strictModel', false),
    apiMonitor: bool(source, 'apiMonitor', false),
    fitMaxTokens: bool(source, 'fitMaxTokens', true),
    offline: bool(source, 'offline', false),
    slotSavePath: str(source, 'slotSavePath', ''),
    loopDirectT1: bool(source, 'loopDirectT1', false),
    extraArgs: typeof source?.extraArgs === 'string' ? source.extraArgs : '',

    // ── 引擎参数（原样带给派生 config；空串/哨兵值表示不动）──────────
    engineKv: str(source, 'engineKv', ''),
    engineMaxContext: num(source, 'engineMaxContext', 0),
    engineKvResident: num(source, 'engineKvResident', 0),
    enginePrefill: str(source, 'enginePrefill', ''),
    enginePromptCache: num(source, 'enginePromptCache', -1),
    engineExpertCache: str(source, 'engineExpertCache', ''),
    engineSpec: num(source, 'engineSpec', -1),
    engineDraftConf: num(source, 'engineDraftConf', 0),
    engineDraftCap: num(source, 'engineDraftCap', 0),
    engineVramReserveMib: num(source, 'engineVramReserveMib', -1),
    engineExpertPlacement: str(source, 'engineExpertPlacement', ''),
    engineVision: str(source, 'engineVision', ''),
    engineDraft: str(source, 'engineDraft', ''),
    engineRopeScaling: str(source, 'engineRopeScaling', ''),
    engineRopeScale: num(source, 'engineRopeScale', 0),
    engineLoopPasses: num(source, 'engineLoopPasses', 0),
    engineBatch: num(source, 'engineBatch', 0),
    engineSlots: num(source, 'engineSlots', 1),
    engineTemperature: num(source, 'engineTemperature', -1),
    engineTopP: num(source, 'engineTopP', 0),
    engineTopK: num(source, 'engineTopK', 0),
    engineMinP: num(source, 'engineMinP', 0),
    engineRepeatPenalty: num(source, 'engineRepeatPenalty', 0),
    engineSeed: num(source, 'engineSeed', -2),
    engineExtraArgs: typeof source?.engineExtraArgs === 'string' ? source.engineExtraArgs : '',

    dataDir,
  }
}

/**
 * 引擎托管：探测 / 启动 / 停止本机 STRATA 服务。
 *
 * 为什么不用 `child_process.spawn` 直接起 server.py：
 * 官方启动脚本（`启动-UD-Q4_K_M.bat`）依赖三个环境变量（STRATA_DATA、
 * STRATA_COMPONENTS_DIR、PYTHONPATH），且工作目录必须是安装根。这里照抄
 * 它的做法，但用 `spawn` + `windowsHide` 取代 `start`，这样进程是我们
 * 的子进程、能被正确回收（关 DSH 时引擎不会变成孤儿）。
 *
 * 探测用 HTTP 而不是「进程在不在」：用户可能自己起了引擎、或者在另一个
 * 端口，靠端口探测才能分清「该不该再拉一个」。
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { buildEngineConfig } from './engineConfig.js'
import { findControlDir } from './controlDir.js'

/** 探测 /v1/models，返回模型 id 列表；连不上返回 undefined。 */
export async function probeModels(baseUrl, timeoutMs = 2500, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${baseUrl}/v1/models`, {
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      return undefined
    }
    const body = await response.json()
    const rows = Array.isArray(body?.data) ? body.data : []
    const ids = rows.map((row) => row?.id).filter((id) => typeof id === 'string' && id !== '')
    return ids.length > 0 ? ids : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/** 引擎健康快照：用于面板与工具输出。 */
export async function snapshot(baseUrl) {
  const started = Date.now()
  const ids = await probeModels(baseUrl)
  if (ids === undefined) {
    // model 必须显式给 null：宿主对工具输出做 lossless-JSON 校验，
    // 缺键（undefined）会让整个工具调用失败，报 "value is not lossless JSON"。
    return { running: false, baseUrl, latencyMs: Date.now() - started, models: [], model: null }
  }
  return {
    running: true,
    baseUrl,
    latencyMs: Date.now() - started,
    models: ids,
    model: ids[0],
  }
}

/** 在安装根下找可用的 config json（优先带 ud-q4* 的，其次任意）。 */
export function findConfigFile(strataRoot, preferred) {
  if (preferred !== '' && preferred !== undefined) {
    return existsSync(preferred) ? preferred : undefined
  }
  const dir = join(strataRoot, 'configs')
  let names
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch {
    return undefined
  }
  if (names.length === 0) return undefined
  // 优先名字里带 ud-q4 的（本机就是这一档），否则按文件名排序取第一个。
  const preferredName = names.find((name) => /ud-q4_k_m/i.test(name))
  const chosen = preferredName ?? names.find((name) => /ud-q4/i.test(name)) ?? names.sort()[0]
  return join(dir, chosen)
}

/**
 * 把设置页的字段拼成 server.py 的命令行。
 *
 * 每一条都映射到一个真实存在的开关（见 `server.py --help`）。约定：
 * 凡是「0 / -1 / 空」都表示「不传」——引擎对缺省参数有自己的默认值，
 * 硬发会把它覆盖成我们不理解的东西。
 */
export function buildServerArgs(config, install, configFile) {
  const args = [
    install.server,
    '--engine',
    'strata',
    '--config',
    configFile,
    '--port',
    String(config.port),
  ]

  if (config.host !== '127.0.0.1' && config.host !== '') {
    args.push('--host', config.host)
  }
  if (config.parallel > 0) args.push('--parallel', String(config.parallel))
  if (config.maxQueue >= 0) args.push('--max-queue', String(config.maxQueue))
  if (config.queueTimeoutSeconds > 0) args.push('--queue-timeout', String(config.queueTimeoutSeconds))
  if (config.lazy) args.push('--lazy')
  if (config.idleUnloadSeconds > 0) args.push('--idle-unload', String(config.idleUnloadSeconds))
  if (config.minFreeVramMib > 0) args.push('--min-free-vram-mib', String(config.minFreeVramMib))
  if (config.strictModel) args.push('--strict-model')
  if (config.apiMonitor) args.push('--api-monitor')
  args.push(config.fitMaxTokens === true ? '--fit-max-tokens' : '--no-fit-max-tokens')
  if (config.offline) args.push('--offline')
  if (config.loopDirectT1) args.push('--loop-direct-t1')
  if (typeof config.slotSavePath === 'string' && config.slotSavePath !== '') {
    args.push('--slot-save-path', config.slotSavePath)
  }

  // 用户自填的额外参数（空格分隔，支持双引号包住含空格的路径）。
  if (typeof config.extraArgs === 'string' && config.extraArgs.trim() !== '') {
    args.push(...splitArgs(config.extraArgs))
  }
  return args
}

/** 极简分词：双引号内的空格不切分，引号本身去掉。 */
export function splitArgs(text) {
  const out = []
  let current = ''
  let quoted = false
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted && /\s/.test(char)) {
      if (current !== '') {
        out.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current !== '') out.push(current)
  return out
}

/** 校验安装根是否像个 STRATA 安装。 */
export function inspectInstall(strataRoot) {
  const control = findControlDir(strataRoot)
  const controlDir = control?.path ?? join(strataRoot, '_control0177')
  const python = join(controlDir, 'python', 'python.exe')
  const server = join(controlDir, 'serve', 'server.py')
  const components = join(strataRoot, 'components')
  return {
    root: strataRoot,
    controlDir,
    controlVersion: control?.version ?? null,
    exists: existsSync(strataRoot),
    python,
    pythonOk: existsSync(python),
    server,
    serverOk: existsSync(server),
    components,
    componentsOk: existsSync(components),
    // 找不到配置时必须是 null 而不是 undefined：这个值会进 strata_status 的
    // 工具输出，而宿主对工具输出做 lossless-JSON 校验，undefined 会让整个
    // 调用失败（报 `value is not lossless JSON`）。
    configFile: findConfigFile(strataRoot) ?? null,
    ok: existsSync(python) && existsSync(server),
  }
}

/**
 * 一个托管中的引擎进程。同一时刻只允许一个（端口是独占资源）。
 */
export class EngineHost {
  constructor(getConfig, logger) {
    this.getConfig = getConfig
    this.logger = logger
    this.child = undefined
    this.startedAt = undefined
    /** 最近一次 spawn 的完整命令行，面板与工具都能看到。 */
    this.commandLine = undefined
    /** 最近 N 行 stdout/stderr，启动失败时最有用。 */
    this.tail = []
    this.tailLimit = 200
    /**
     * 启动阶段。设置页的按钮要立刻有反馈，所以 spawn 与「等端口就绪」必须
     * 分开：前者同步返回，后者在后台跑并把结果记在这里。
     *   idle → 没有托管进程
     *   starting → 已 spawn，还在等端口
     *   ready → 端口已响应
     *   failed → spawn 失败 / 进程早退 / 等待超时
     */
    this.phase = 'idle'
    this.lastError = undefined
    this.readyAt = undefined
    /** 最近一次启动用的派生配置信息：{path, derived, changed[], error?}。 */
    this.derivedInfo = undefined
    /** 最近一次启动对应的模型档案 id（用于判断正在运行的模型配置是否过期）。 */
    this.profileId = null
  }

  /** 进程是否还活着（我们自己起的那个）。 */
  get alive() {
    if (this.child === undefined) return false
    return this.child.exitCode === null && this.child.signalCode === null
  }

  get pid() {
    return this.child?.pid
  }

  /** 派生配置的信息（改了哪些引擎参数），面板上要显示。 */
  get derived() {
    return this.derivedInfo
  }

  status() {
    // 注意：这里所有「可能没有值」的字段都必须给 null，不能留 undefined。
    // 宿主对工具输出版本做 lossless-JSON 校验，undefined 会被判成
    // `value is not lossless JSON` 而整个工具调用失败 —— 这个坑踩过。
    return {
      managed: this.child !== undefined,
      alive: this.alive,
      pid: this.pid ?? null,
      startedAt: this.startedAt ?? null,
      uptimeMs: this.startedAt === undefined ? 0 : Date.now() - this.startedAt,
      commandLine: this.commandLine ?? null,
      tail: this.tail.slice(-40),
      phase: this.phase,
      lastError: this.lastError ?? null,
      readyAt: this.readyAt ?? null,
      derived: this.derivedInfo ?? null,
      profileId: this.profileId ?? null,
    }
  }

  push(line) {
    this.tail.push(line)
    if (this.tail.length > this.tailLimit) this.tail.splice(0, this.tail.length - this.tailLimit)
  }

  /**
   * 只做同步那一半：校验前置条件 + spawn。
   * 立即返回，不碰网络、不等待。
   * @returns {{ok: true} | {ok: false, error: string, tail?: string[]}}
   */
  spawnNow() {
    const config = this.getConfig()
    if (!config.manageEngine) {
      return { ok: false, error: '插件配置里 manageEngine 已关闭，不会托管引擎进程' }
    }
    if (this.alive) {
      return { ok: false, error: `引擎已经由本插件托管并在运行（pid ${this.pid}）` }
    }

    const install = inspectInstall(config.strataRoot)
    if (!install.ok) {
      return {
        ok: false,
        error: `安装根不完整：${config.strataRoot}（python ${install.pythonOk ? 'ok' : '缺失'}，server.py ${install.serverOk ? 'ok' : '缺失'}）`,
      }
    }
    const configFile = findConfigFile(config.strataRoot, config.configFile)
    if (configFile === undefined) {
      return { ok: false, error: `在 ${join(config.strataRoot, 'configs')} 下找不到任何 .json 配置` }
    }

    // 引擎侧参数（--kv / --expert-cache / --spec …）不是 server.py 的开关，
    // 只能落到 config json 里。这里生成一份派生副本，绝不改用户原文件。
    const derived = buildEngineConfig(config, configFile)
    this.derivedInfo = derived
    if (derived.error !== undefined) {
      return { ok: false, error: `派生引擎配置失败：${derived.error}` }
    }
    const effectiveConfigFile = derived.path
    this.push(
      derived.derived
        ? `[host] 派生配置：${effectiveConfigFile}（覆盖 ${derived.changed.join('、') || '无'}）`
        : `[host] 使用原配置：${effectiveConfigFile}`,
    )

    const args = buildServerArgs(config, install, effectiveConfigFile)
    const env = {
      ...process.env,
      STRATA_DATA: config.strataRoot,
      STRATA_COMPONENTS_DIR: install.components,
      PYTHONPATH: install.controlDir,
    }
    this.commandLine = `${install.python} ${args.join(' ')}`

    this.push(`[host] spawn: ${this.commandLine}`)
    this.push(`[host] cwd: ${config.strataRoot}`)

    let child
    try {
      child = spawn(install.python, args, {
        cwd: config.strataRoot,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      return { ok: false, error: `spawn 失败：${error?.message ?? error}`, tail: this.tail.slice(-40) }
    }

    this.child = child
    this.profileId = typeof config.profileId === 'string' && config.profileId !== '' ? config.profileId : null
    this.startedAt = Date.now()
    this.phase = 'starting'
    this.lastError = undefined
    this.readyAt = undefined

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim() !== '') this.push(line)
    })
    child.stderr?.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim() !== '') this.push(`[stderr] ${line}`)
    })
    child.on('exit', (code, signal) => {
      this.push(`[host] exit code=${code} signal=${signal}`)
      this.child = undefined
      this.startedAt = undefined
      // 进程退出了：如果还没 ready，这就是一次失败，把原因留在面板上。
      if (this.phase !== 'ready') {
        this.phase = 'failed'
        this.lastError = `引擎进程退出（code=${code} signal=${signal}），见下方日志`
      } else {
        this.phase = 'idle'
      }
      this.readyAt = undefined
    })
    child.on('error', (error) => {
      this.push(`[host] child error: ${error?.message ?? error}`)
      this.phase = 'failed'
      this.lastError = `子进程错误：${error?.message ?? error}`
    })

    return { ok: true }
  }

  /**
   * 等端口就绪（异步那一半）。spawnNow 之后调用。
   * @returns {{ok: true, pid: number, models: string[], waitedMs: number} | {ok: false, error: string, tail: string[]}}
   */
  async waitReady() {
    const config = this.getConfig()
    const startedAt = this.startedAt ?? Date.now()
    // 等端口就绪。引擎要预热权重，首次可能要几十秒到两分钟。
    const deadline = Date.now() + config.startupWaitSeconds * 1000
    while (Date.now() < deadline) {
      if (!this.alive) {
        this.phase = 'failed'
        this.lastError = '引擎进程在端口就绪前就退出了，看 tail 里的 stderr'
        return {
          ok: false,
          error: '引擎进程在端口就绪前就退出了，看 tail 里的 stderr',
          tail: this.tail.slice(-40),
        }
      }
      const models = await probeModels(config.baseUrl, 3000)
      if (models !== undefined) {
        this.phase = 'ready'
        this.readyAt = Date.now()
        return { ok: true, pid: this.pid, models, waitedMs: Date.now() - startedAt }
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }

    this.phase = 'failed'
    this.lastError = `${config.startupWaitSeconds}s 内端口没就绪（进程还活着，可能仍在预热）`
    return {
      ok: false,
      error: `${config.startupWaitSeconds}s 内端口没就绪（进程还活着，pid ${this.pid}，可能仍在预热）`,
      tail: this.tail.slice(-40),
    }
  }

  /**
   * 只拉起进程，不等端口 —— 设置页按钮走这条，立刻返回。
   * 就绪与否让前端轮询 /status 看 phase。
   */
  startInBackground() {
    void (async () => {
      const config = this.getConfig()
      // 端口上已经有服务（用户自己起的）就不要再拉一个。
      const existing = await probeModels(config.baseUrl)
      if (existing !== undefined) {
        this.phase = 'ready'
        this.lastError = undefined
        this.push(`[host] 端点已有服务在响应（${existing.join(', ')}），不再重复启动`)
        return
      }
      const spawned = this.spawnNow()
      if (!spawned.ok) {
        this.phase = 'failed'
        this.lastError = spawned.error
        this.push(`[host] 启动前置检查失败：${spawned.error}`)
        return
      }
      const ready = await this.waitReady()
      if (!ready.ok) this.push(`[host] 启动未完成：${ready.error}`)
    })().catch((error) => {
      this.phase = 'failed'
      this.lastError = `后台启动异常：${error?.message ?? error}`
      this.push(`[host] background start failed: ${error?.message ?? error}`)
    })
  }

  /**
   * 启动引擎并**同步等待**端口就绪（工具里需要一次性拿到结果时用）。
   * 设置页不要走这条，否则按钮会挂住几十秒。
   */
  async start() {
    const config = this.getConfig()
    if (this.alive) {
      return { ok: false, error: `引擎已经由本插件托管并在运行（pid ${this.pid}）` }
    }
    // 端口上已经有服务（用户自己起的）就不要再拉一个。
    const existing = await probeModels(config.baseUrl)
    if (existing !== undefined) {
      return {
        ok: false,
        error: `端口上已有引擎在响应（${config.baseUrl}），模型：${existing.join(', ')}。要自己托管请先停掉它。`,
      }
    }
    const spawned = this.spawnNow()
    if (!spawned.ok) return spawned
    return this.waitReady()
  }

  /** 停止我们托管的进程。 */
  async stop() {
    const child = this.child
    if (child === undefined) {
      return { ok: false, error: '本插件当前没有托管中的引擎进程' }
    }
    const config = this.getConfig()
    const pid = child.pid

    const exited = new Promise((resolve) => child.once('exit', () => resolve(true)))

    try {
      if (config.forceKill) {
        // 引擎是 python 拉起的 strata.exe，只杀 python 会留下子进程占着显存。
        // Windows 上用 taskkill /T 连整棵进程树一起收。
        await new Promise((resolve) => {
          const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
          killer.on('exit', () => resolve(undefined))
          killer.on('error', () => resolve(undefined))
        })
      } else {
        child.kill()
      }
    } catch (error) {
      return { ok: false, error: `停止失败：${error?.message ?? error}` }
    }

    const done = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), 8000))])
    if (done === false) {
      return { ok: false, error: `pid ${pid} 在 8s 内没有退出` }
    }
    this.child = undefined
    this.startedAt = undefined
    this.phase = 'idle'
    this.lastError = undefined
    this.readyAt = undefined
    return { ok: true, pid }
  }
}

/** 安装根下的磁盘占用（面板用，别每次都算）。 */
export function installSize(strataRoot) {
  const target = join(strataRoot, 'models')
  try {
    const stat = statSync(target)
    return stat.isDirectory() ? true : false
  } catch {
    return false
  }
}

/**
 * 可选的 llama-server 接入。
 *
 * 与 STRATA 引擎托管保持同样的边界：
 *   - 只有用户点「启动 llama-server」才会拉起进程，加载模型；
 *   - 环境检测只检查文件是否存在，不启动进程、不做网络请求；
 *   - 只管理自己启动的子进程，端口上已有外部服务时不会重复拉起，也不会去杀它。
 */

import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { probeModels, splitArgs } from './engine.js'

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** llama-server 的 OpenAI 兼容端点根地址（始终只监听本机回环）。 */
export function llamaBaseUrl(config) {
  const port = Number(config?.llamaPort)
  return `http://127.0.0.1:${Number.isFinite(port) && port > 0 && port < 65536 ? Math.trunc(port) : 9931}`
}

/** llama-server 的模型别名：优先 llamaAlias，否则取 GGUF 文件名（去扩展名）。 */
export function llamaModelAlias(config) {
  const alias = typeof config?.llamaAlias === 'string' ? config.llamaAlias.trim() : ''
  if (alias !== '') return alias
  const model = typeof config?.llamaModelPath === 'string' ? config.llamaModelPath.trim() : ''
  if (model === '') return 'llama-model'
  return basename(model).replace(/\.gguf$/i, '')
}

/**
 * 同步扫描 llama-server 可选功能的环境。
 * 必需项：llama-server 可执行文件、GGUF 模型文件；草稿模型（MTP/DFlash）为可选项。
 * 不启动进程，不做网络请求，不读取模型内容。
 */
export function scanLlamaEnvironment(config) {
  const serverPath = typeof config?.llamaServerPath === 'string' ? config.llamaServerPath.trim() : ''
  const modelPath = typeof config?.llamaModelPath === 'string' ? config.llamaModelPath.trim() : ''
  const draftPath = typeof config?.llamaDraftPath === 'string' ? config.llamaDraftPath.trim() : ''
  const items = [
    {
      key: 'llama-server',
      label: 'llama-server 程序',
      required: true,
      ok: serverPath !== '' && isFile(serverPath),
      path: serverPath,
      detail:
        serverPath === ''
          ? '未填写 llama-server.exe 路径'
          : isFile(serverPath)
            ? ''
            : '文件不存在',
    },
    {
      key: 'llama-model',
      label: 'llama-server 模型文件（GGUF）',
      required: true,
      ok: modelPath !== '' && isFile(modelPath),
      path: modelPath,
      detail:
        modelPath === ''
          ? '未填写模型 GGUF 路径'
          : isFile(modelPath)
            ? ''
            : '文件不存在',
    },
    {
      key: 'llama-draft',
      label: 'MTP / DFlash 草稿模型（可选）',
      required: false,
      ok: draftPath === '' ? true : isFile(draftPath),
      path: draftPath,
      detail:
        draftPath === ''
          ? '未设置（可选）'
          : isFile(draftPath)
            ? ''
            : '文件不存在（可选）',
    },
  ]
  const missingItems = items.filter((item) => item.required && !item.ok)
  const requiredCount = items.filter((item) => item.required).length
  const passedRequiredCount = requiredCount - missingItems.length
  return {
    ok: missingItems.length === 0,
    items,
    requiredCount,
    passedRequiredCount,
    missingCount: missingItems.length,
    missingItems: missingItems.map((item) => ({
      key: item.key,
      label: item.label,
      path: item.path,
      detail: item.detail,
    })),
    optionalMissing: items
      .filter((item) => !item.required && !item.ok)
      .map((item) => ({ key: item.key, label: item.label, path: item.path, detail: item.detail })),
    serverOk: items[0].ok,
    modelOk: items[1].ok,
    draftOk: items[2].ok,
    serverPath,
    modelPath,
    draftPath,
    alias: llamaModelAlias(config),
    baseUrl: llamaBaseUrl(config),
  }
}

/** 拼 llama-server 命令行（路径直接作为 argv，不经过 shell）。 */
export function buildLlamaArgs(config) {
  const modelPath = typeof config?.llamaModelPath === 'string' ? config.llamaModelPath.trim() : ''
  const draftPath = typeof config?.llamaDraftPath === 'string' ? config.llamaDraftPath.trim() : ''
  const port = Number.isFinite(Number(config?.llamaPort)) ? Math.trunc(Number(config.llamaPort)) : 9931
  const contextSize = Number.isFinite(Number(config?.llamaContextSize)) ? Math.trunc(Number(config.llamaContextSize)) : 0
  const args = ['-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '--alias', llamaModelAlias(config)]
  if (contextSize > 0) args.push('--ctx-size', String(contextSize))
  const draftType = typeof config?.llamaDraftType === 'string' ? config.llamaDraftType.trim() : ''
  if (draftPath !== '' && draftType !== 'none') {
    args.push('-md', draftPath)
    if (draftType !== '') args.push('--spec-type', draftType)
    const draftMax = Number.isFinite(Number(config?.llamaDraftMax)) ? Math.trunc(Number(config.llamaDraftMax)) : 0
    if (draftMax > 0) args.push('--spec-draft-n-max', String(draftMax))
  }
  const extraArgs = typeof config?.llamaExtraArgs === 'string' ? config.llamaExtraArgs : ''
  if (extraArgs.trim() !== '') args.push(...splitArgs(extraArgs))
  return args
}

/** 一个托管中的 llama-server 进程（与 EngineHost 同样的单进程模型）。 */
export class LlamaHost {
  constructor(getConfig, logger) {
    this.getConfig = getConfig
    this.logger = logger
    this.child = undefined
    this.startedAt = undefined
    this.commandLine = undefined
    this.tail = []
    this.tailLimit = 200
    this.phase = 'idle'
    this.lastError = undefined
    this.readyAt = undefined
  }

  get alive() {
    if (this.child === undefined) return false
    return this.child.exitCode === null && this.child.signalCode === null
  }

  get pid() {
    return this.child?.pid
  }

  status() {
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
    }
  }

  push(line) {
    this.tail.push(line)
    if (this.tail.length > this.tailLimit) this.tail.splice(0, this.tail.length - this.tailLimit)
  }

  spawnNow() {
    const config = this.getConfig()
    if (this.alive) {
      return { ok: false, error: `llama-server 已经由本插件托管并在运行（pid ${this.pid}）` }
    }
    const scan = scanLlamaEnvironment(config)
    if (!scan.ok) {
      const missing = scan.missingItems.map((item) => item.label).join('、')
      return { ok: false, error: `llama-server 环境不完整：缺少 ${missing}` }
    }
    const serverPath = scan.serverPath
    const args = buildLlamaArgs(config)
    this.commandLine = `${serverPath} ${args.join(' ')}`
    this.push(`[llama] spawn: ${this.commandLine}`)

    let child
    try {
      child = spawn(serverPath, args, {
        cwd: dirname(serverPath),
        env: { ...process.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      return { ok: false, error: `spawn 失败：${error?.message ?? error}`, tail: this.tail.slice(-40) }
    }
    this.child = child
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
      this.push(`[llama] exit code=${code} signal=${signal}`)
      this.child = undefined
      this.startedAt = undefined
      if (this.phase !== 'ready') {
        this.phase = 'failed'
        this.lastError = `llama-server 退出（code=${code} signal=${signal}），见下方日志`
      } else {
        this.phase = 'idle'
      }
      this.readyAt = undefined
    })
    child.on('error', (error) => {
      this.push(`[llama] child error: ${error?.message ?? error}`)
      this.phase = 'failed'
      this.lastError = `子进程错误：${error?.message ?? error}`
    })
    return { ok: true }
  }

  async waitReady() {
    const config = this.getConfig()
    const baseUrl = llamaBaseUrl(config)
    const startedAt = this.startedAt ?? Date.now()
    const deadline = Date.now() + Math.max(5, Number(config.startupWaitSeconds) || 180) * 1000
    while (Date.now() < deadline) {
      if (!this.alive) {
        this.phase = 'failed'
        this.lastError = 'llama-server 在端口就绪前就退出了，看 tail 里的 stderr'
        return { ok: false, error: this.lastError, tail: this.tail.slice(-40) }
      }
      const models = await probeModels(baseUrl, 3000)
      if (models !== undefined) {
        this.phase = 'ready'
        this.readyAt = Date.now()
        return { ok: true, pid: this.pid, models, waitedMs: Date.now() - startedAt }
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    this.phase = 'failed'
    this.lastError = `${config.startupWaitSeconds}s 内 llama-server 端口没就绪（进程还活着，可能仍在加载模型）`
    return {
      ok: false,
      error: `${this.lastError}（pid ${this.pid}）`,
      tail: this.tail.slice(-40),
    }
  }

  /** 只拉起进程、后台等就绪；设置页按钮走这条。 */
  startInBackground() {
    void (async () => {
      const config = this.getConfig()
      const existing = await probeModels(llamaBaseUrl(config))
      if (existing !== undefined) {
        this.phase = 'ready'
        this.lastError = undefined
        this.push(`[llama] 端点已有服务在响应（${existing.join(', ')}），不再重复启动`)
        return
      }
      const spawned = this.spawnNow()
      if (!spawned.ok) {
        this.phase = 'failed'
        this.lastError = spawned.error
        this.push(`[llama] 启动前置检查失败：${spawned.error}`)
        return
      }
      const ready = await this.waitReady()
      if (!ready.ok) this.push(`[llama] 启动未完成：${ready.error}`)
    })().catch((error) => {
      this.phase = 'failed'
      this.lastError = `后台启动异常：${error?.message ?? error}`
      this.push(`[llama] background start failed: ${error?.message ?? error}`)
    })
  }

  /** 同步等就绪（工具/脚本用）。 */
  async start() {
    const config = this.getConfig()
    if (this.alive) {
      return { ok: false, error: `llama-server 已经由本插件托管并在运行（pid ${this.pid}）` }
    }
    const existing = await probeModels(llamaBaseUrl(config))
    if (existing !== undefined) {
      return {
        ok: false,
        error: `端口上已有 llama-server 在响应（${llamaBaseUrl(config)}），模型：${existing.join(', ')}。要自己托管请先停掉它。`,
      }
    }
    const spawned = this.spawnNow()
    if (!spawned.ok) return spawned
    return this.waitReady()
  }

  async stop() {
    const child = this.child
    if (child === undefined) {
      return { ok: false, error: '本插件当前没有托管中的 llama-server 进程' }
    }
    const config = this.getConfig()
    const pid = child.pid
    const exited = new Promise((resolve) => child.once('exit', () => resolve(true)))
    try {
      if (config.forceKill) {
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
    if (done === false) return { ok: false, error: `pid ${pid} 在 8s 内没有退出` }
    this.child = undefined
    this.startedAt = undefined
    this.phase = 'idle'
    this.lastError = undefined
    this.readyAt = undefined
    return { ok: true, pid }
  }
}

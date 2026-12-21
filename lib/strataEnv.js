/**
 * STRATA 启动环境检查与官方引擎下载。
 *
 * 设计边界（不要越过去）：
 *   1. 只做本地文件扫描与官方引擎包的下载/解压/校验，**不启动任何 STRATA
 *      进程，也不加载模型**。检查和下载都不占显存。
 *   2. 引擎清单从 Niko1221/Strata 的 latest signed feed 获取，使用内置
 *      Ed25519 公钥校验原始字节；校验失败直接拒绝，绝不从客户端拿 URL 下载。
 *   3. 下载只安装到缺失的位置：已有控制端目录或引擎目录不覆盖。
 *   4. 安装先解压到安装根下的临时目录，逐文件校验后再 rename 到最终位置，
 *      失败不会留下半解压的目标目录。
 */

import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { controlDirName, findControlDir } from './controlDir.js'

export const FEED_URL =
  'https://github.com/Niko1221/Strata/releases/latest/download/strata-feed.json'

export const UPDATE_KEY_ID = '5d1bc23abbeffd0d'
export const UPDATE_PUBLIC_KEY_B64 = 'KjnXZB0T1r3dmBNot8h+c4rTicRtllg1LH9fUlTw4ZY='

/** Ed25519 SubjectPublicKeyInfo 的前 12 字节；后 32 字节是裸公钥。 */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

const FEED_CACHE_MS = 5 * 60 * 1000

/** 组件 id → feed 里的 shape 名。本插件主要用 q4_lite，顺带支持另一档。 */
const COMPONENT_SHAPES = {
  'strata-q4-lite': 'q4_lite',
  'strata-inkling': 'inkling2',
}

export class EnvError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'EnvError'
    this.status = status
  }
}

/** 用 SPKI 公钥验证 Ed25519 签名；失败返回 false，不抛。 */
export function verifyEd25519(payload, signatureB64, publicKeyB64 = UPDATE_PUBLIC_KEY_B64) {
  try {
    const raw = Buffer.from(publicKeyB64, 'base64')
    if (raw.length !== 32) return false
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: 'der',
      type: 'spki',
    })
    const signature = Buffer.from(String(signatureB64 ?? ''), 'base64')
    if (signature.length !== 64) return false
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    return verify(null, data, key, signature)
  } catch {
    return false
  }
}

/** 与 feed 的 platform 字段对齐（如 windows-x86_64）。 */
export function currentPlatform() {
  const os =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'arm64' : process.arch
  return `${os}-${arch}`
}

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let index = 0
  let value = bytes
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function asFiniteNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function compareVersions(left, right) {
  const parse = (value) => {
    const match = String(value ?? '').match(/^(\d+(?:\.\d+)*)/)
    return match === null ? [] : match[1].split('.').map(Number)
  }
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function versionAtLeast(actual, minimum) {
  if (typeof minimum !== 'string' || minimum.trim() === '') return true
  if (typeof actual !== 'string' || actual.trim() === '') return false
  return compareVersions(actual, minimum) >= 0
}

function isDir(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isSafeRelative(path) {
  if (typeof path !== 'string' || path.trim() === '') return false
  const normalized = path.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  return !normalized.split('/').includes('..')
}

function absoluteUrl(url) {
  return new URL(String(url), FEED_URL).href
}

function safeArchiveName(url, fallback) {
  try {
    const name = basename(new URL(String(url)).pathname)
    return name !== '' ? name : fallback
  } catch {
    return fallback
  }
}

function readFileText(path) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return null
  }
}

async function fetchBytes(url, { timeoutMs = 30_000, maxBytes = 16 * 1024 * 1024 } = {}) {
  let response
  try {
    response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'dsh-strata-local/0.1' },
    })
  } catch (error) {
    throw new EnvError(502, `无法连接 ${url}（${error?.message ?? error}）`)
  }
  if (!response.ok) {
    throw new EnvError(502, `请求 ${url} 失败：HTTP ${response.status}`)
  }
  const reader = response.body?.getReader()
  if (reader === undefined) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > maxBytes) throw new EnvError(502, `响应过大：${url}`)
    return buffer
  }
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = Buffer.from(value)
    size += chunk.length
    if (size > maxBytes) {
      await reader.cancel()
      throw new EnvError(502, `响应过大：${url}`)
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

let feedCache = null

/**
 * 拉取并验证官方 feed。缓存 5 分钟；下载前 force=true 重新取，拿到最新签名清单。
 * @returns {Promise<object>} feed JSON
 */
export async function loadFeed({ force = false } = {}) {
  const now = Date.now()
  if (!force && feedCache !== null && now - feedCache.at < FEED_CACHE_MS) return feedCache.feed

  const [feedBytes, signatureBytes] = await Promise.all([
    fetchBytes(FEED_URL),
    fetchBytes(`${FEED_URL}.sig`),
  ])

  let signature
  try {
    signature = JSON.parse(signatureBytes.toString('utf8'))
  } catch {
    throw new EnvError(502, '官方引擎清单的签名文件不是有效 JSON')
  }
  if (
    signature?.alg !== 'ed25519' ||
    String(signature?.key_id ?? '').toLowerCase() !== UPDATE_KEY_ID ||
    !verifyEd25519(feedBytes, signature?.value)
  ) {
    throw new EnvError(502, '官方引擎清单签名校验失败，已拒绝使用')
  }

  let feed
  try {
    feed = JSON.parse(feedBytes.toString('utf8'))
  } catch {
    throw new EnvError(502, '官方引擎清单不是有效 JSON')
  }
  if (feed === null || typeof feed !== 'object' || Array.isArray(feed)) {
    throw new EnvError(502, '官方引擎清单格式不正确')
  }
  feedCache = { at: now, feed }
  return feed
}

/** 读取安装根下 configs/*.json 中的 exe: component:<id> 依赖。 */
function readConfigFiles(root) {
  const dir = join(root, 'configs')
  let names = []
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort()
  } catch {
    names = []
  }
  const files = []
  for (const name of names) {
    const file = join(dir, name)
    let config = null
    try {
      config = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      config = null
    }
    const exe = config !== null && typeof config === 'object' ? config.exe : undefined
    const componentId =
      typeof exe === 'string' && exe.startsWith('component:')
        ? exe.slice('component:'.length).trim()
        : null
    files.push({ name, file, componentId })
  }
  return files
}

function requiredComponents(root) {
  const ids = []
  for (const config of readConfigFiles(root)) {
    if (config.componentId !== null && config.componentId !== '' && !ids.includes(config.componentId)) {
      ids.push(config.componentId)
    }
  }
  // 没有任何配置时，本插件默认需要 q4_lite 引擎。
  if (ids.length === 0) ids.push('strata-q4-lite')
  return ids.map((id) => ({ id, shape: COMPONENT_SHAPES[id] ?? null }))
}

function componentLabel(id, shape) {
  if (shape !== null && shape !== undefined) return `${shape} 引擎（${id}）`
  return id === 'strata-engine' ? '主引擎（strata-engine）' : `引擎（${id}）`
}

function candidateEngineBases(root, componentId, shape) {
  const components = join(root, 'components')
  const bases = []
  if (componentId === 'strata-engine') {
    bases.push(join(components, 'engine'))
  } else if (shape !== null && shape !== undefined) {
    bases.push(join(components, 'shapes', shape, 'engine'))
  } else {
    try {
      for (const name of readdirSync(join(components, 'shapes'))) {
        bases.push(join(components, 'shapes', name, 'engine'))
      }
    } catch {
      /* 没有 shapes 目录 */
    }
    bases.push(join(components, 'engine'))
  }
  return [...new Set(bases)]
}

/**
 * 在安装根下查找某个组件的已安装引擎。返回按版本从新到旧排序的数组；
 * valid 只检查清单可解析且 entrypoint 文件存在，逐文件哈希留到下载安装时做。
 */
export function findInstalledEngines(root, componentId, shape = COMPONENT_SHAPES[componentId] ?? null) {
  const found = []
  for (const base of candidateEngineBases(root, componentId, shape)) {
    let names = []
    try {
      names = readdirSync(base)
    } catch {
      continue
    }
    for (const name of names) {
      const dir = join(base, name)
      if (!isDir(dir)) continue
      const manifestPath = join(dir, 'engine-component.json')
      if (!isFile(manifestPath)) continue
      let manifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        continue
      }
      if (manifest?.id !== componentId) continue
      const entryOk =
        isSafeRelative(manifest.entrypoint) && isFile(join(dir, manifest.entrypoint))
      found.push({
        dir,
        manifest,
        valid: entryOk,
        error: entryOk ? null : '入口程序缺失或清单 entrypoint 无效',
        version: typeof manifest.version === 'string' ? manifest.version : '',
        backend: typeof manifest.backend === 'string' ? manifest.backend : '',
        variant: typeof manifest.variant === 'string' ? manifest.variant : '',
      })
    }
  }
  found.sort((a, b) => compareVersions(b.version, a.version))
  return found
}

function readControlVersion(root) {
  return findControlDir(root)?.version || null
}

/**
 * 同步扫描本地 STRATA 安装根。不会联网、不会启动进程。
 * 返回结构可直接 JSON.stringify（字段均为 string/number/boolean/array/object，无 undefined）。
 */
export function scanEnvironment(rootInput) {
  const root = resolve(String(rootInput ?? ''))
  const rootExists = isDir(root)
  const controlInfo = findControlDir(root)
  const controlDirExists = controlInfo !== null
  const control = controlInfo?.path ?? join(root, '_control0177')
  const componentsDirExists = isDir(join(root, 'components'))
  const configs = readConfigFiles(root)
  const requirements = requiredComponents(root)

  const items = []
  const add = (key, label, required, ok, path, detail = '') => {
    items.push({
      key,
      label,
      required: Boolean(required),
      ok: Boolean(ok),
      path,
      detail,
    })
  }

  add('root', '安装根目录', true, rootExists, root, rootExists ? '' : '目录不存在，请填写一个已存在的文件夹（可以是空文件夹）')
  add(
    'control-dir',
    controlInfo !== null ? `控制端目录 ${controlInfo.name}` : '控制端目录 _control*',
    true,
    controlDirExists,
    control,
    controlDirExists
      ? controlInfo.version !== ''
        ? `版本 ${controlInfo.version}`
        : ''
      : '随官方控制端包一起下载',
  )
  add(
    'control-strata-py',
    '控制端入口 strata.py',
    true,
    isFile(join(control, 'strata.py')),
    join(control, 'strata.py'),
    '',
  )
  add(
    'control-cmd',
    '启动入口 bin/strata.cmd',
    true,
    isFile(join(control, 'bin', 'strata.cmd')),
    join(control, 'bin', 'strata.cmd'),
    '',
  )
  add(
    'control-python',
    '内置 Python',
    true,
    isFile(join(control, 'python', 'python.exe')),
    join(control, 'python', 'python.exe'),
    '',
  )
  add(
    'control-server',
    '服务入口 serve/server.py',
    true,
    isFile(join(control, 'serve', 'server.py')),
    join(control, 'serve', 'server.py'),
    '',
  )
  add(
    'components-dir',
    '引擎组件目录 components',
    true,
    componentsDirExists,
    join(root, 'components'),
    componentsDirExists ? '' : '引擎会安装到 components/shapes/<shape>/engine',
  )

  const missingEngineComponents = []
  for (const requirement of requirements) {
    const installed = findInstalledEngines(root, requirement.id, requirement.shape)
    const best = installed.find((entry) => entry.valid) ?? installed[0]
    const label = componentLabel(requirement.id, requirement.shape)
    const expected =
      requirement.id === 'strata-engine'
        ? join(root, 'components', 'engine')
        : requirement.shape !== null
          ? join(root, 'components', 'shapes', requirement.shape, 'engine')
          : join(root, 'components')
    if (best !== undefined && best.valid) {
      const detail = `已安装 ${best.version || '未知版本'} · ${best.backend || '未知后端'}${
        best.variant !== '' ? `-${best.variant}` : ''
      }`
      add(`engine:${requirement.id}`, label, true, true, best.dir, detail)
    } else {
      missingEngineComponents.push({
        id: requirement.id,
        shape: requirement.shape,
        label,
      })
      add(
        `engine:${requirement.id}`,
        label,
        true,
        false,
        best !== undefined ? best.dir : expected,
        best !== undefined && best.error !== null
          ? best.error
          : `未找到 ${requirement.id} 的 engine-component.json`,
      )
    }
  }

  add(
    'configs',
    '启动配置 configs/*.json',
    false,
    configs.length > 0,
    join(root, 'configs'),
    configs.length > 0
      ? `找到 ${configs.length} 个配置`
      : '未找到 .json 配置（引擎文件完整；启动模型前需要配置，可在「本机 STRATA」页指定或稍后生成）',
  )

  const missingItems = items.filter((item) => item.required && !item.ok)
  const requiredCount = items.filter((item) => item.required).length
  const passedRequiredCount = requiredCount - missingItems.length
  const controlRequiredItems = items.filter((item) =>
    ['control-dir', 'control-strata-py', 'control-cmd', 'control-python', 'control-server'].includes(
      item.key,
    ),
  )
  const controlOk = controlRequiredItems.every((item) => item.ok)
  const missingEngineComponentsDetailed = requirements
    .filter((requirement) => missingEngineComponents.some((entry) => entry.id === requirement.id))
    .map((requirement) => ({
      id: requirement.id,
      shape: requirement.shape,
      label: componentLabel(requirement.id, requirement.shape),
    }))

  return {
    root,
    exists: rootExists,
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
    missingEngineComponents: missingEngineComponentsDetailed,
    ok: missingItems.length === 0,
    needsDownload: rootExists && missingItems.length > 0,
    controlOk,
    controlDirExists,
    componentsDirExists,
    configCount: configs.length,
    configFiles: configs.map((config) => config.name),
    requiredComponents: requirements,
  }
}

function execFileAsync(file, args, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error !== null) {
        error.stdout = String(stdout ?? '')
        error.stderr = String(stderr ?? '')
        rejectPromise(error)
        return
      }
      resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

async function detectNvidia() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,driver_version', '--format=csv,noheader'],
      { timeout: 4_000, windowsHide: true, maxBuffer: 256 * 1024 },
    )
    const line = stdout
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value !== '')
    if (line === undefined) return null
    const [name, driver] = line.split(',').map((value) => value.trim())
    if (!name || !driver) return null
    return { name, driver }
  } catch {
    return null
  }
}

function variantPreference(pkg, gpu, preferred) {
  if (preferred !== null && pkg.backend === preferred.backend && pkg.variant === preferred.variant) {
    return 0
  }
  if (pkg.backend === 'cuda') {
    if (gpu !== null && pkg.min_driver?.nvidia && !versionAtLeast(gpu.driver, pkg.min_driver.nvidia)) {
      return 9
    }
    return pkg.variant === 'cuda13' ? 1 : pkg.variant === 'cuda12' ? 2 : 3
  }
  return 0
}

function backendRank(pkg, gpu, preferred) {
  if (preferred !== null && pkg.backend === preferred.backend) {
    return pkg.variant === preferred.variant ? 0 : 1
  }
  if (gpu !== null && pkg.backend === 'cuda') {
    if (pkg.min_driver?.nvidia && !versionAtLeast(gpu.driver, pkg.min_driver.nvidia)) return 60
    return 2
  }
  if (pkg.backend === 'cuda') return 5
  if (pkg.backend === 'hip') return 10
  if (pkg.backend === 'sycl') return 11
  return 20
}

function toEngineOption(component, pkg) {
  const version = typeof pkg.version === 'string' ? pkg.version : ''
  const backend = typeof pkg.backend === 'string' ? pkg.backend : ''
  const variant = typeof pkg.variant === 'string' ? pkg.variant : ''
  const size = asFiniteNumber(pkg.size)
  const installedBytes = asFiniteNumber(pkg.installed_bytes, size)
  return {
    key: ['engine', component.shape ?? 'engine', version, pkg.platform ?? '', backend, variant].join('::'),
    componentId: component.id,
    shape: component.shape,
    version,
    platform: typeof pkg.platform === 'string' ? pkg.platform : '',
    backend,
    variant,
    size,
    installedBytes,
    format: typeof pkg.format === 'string' ? pkg.format : 'tar.gz',
    buildId: typeof pkg.build_id === 'string' ? pkg.build_id : '',
    minRuntime: typeof pkg.min_runtime === 'string' ? pkg.min_runtime : null,
    minDriver: pkg.min_driver ?? null,
    sha256: typeof pkg.sha256 === 'string' ? pkg.sha256 : '',
    manifestSha256: typeof pkg.manifest_sha256 === 'string' ? pkg.manifest_sha256 : '',
    url: absoluteUrl(pkg.url),
    label: `${version || '未知版本'} · ${variant || backend || 'generic'} · ${formatBytes(size)}`,
    recommended: false,
  }
}

async function buildOptions(root, feed) {
  const rootAbs = resolve(String(root ?? ''))
  if (!isDir(rootAbs)) throw new EnvError(400, `目录不存在：${rootAbs}`)
  const scan = scanEnvironment(rootAbs)
  const platform = currentPlatform()
  const shapePackages = Array.isArray(feed.shape_engines?.packages)
    ? feed.shape_engines.packages
    : []
  const enginePackages = Array.isArray(feed.engine?.packages) ? feed.engine.packages : []
  const packages = [
    ...enginePackages.map((pkg) => ({ ...pkg, shape: pkg.shape ?? null })),
    ...shapePackages.map((pkg) => ({ ...pkg, shape: pkg.shape ?? null })),
  ].filter((pkg) => pkg?.platform === platform && typeof pkg.url === 'string' && pkg.url !== '')

  const controlPackages = Array.isArray(feed.control?.packages) ? feed.control.packages : []
  const controlPackage =
    controlPackages.find((pkg) => pkg?.platform === platform && typeof pkg.url === 'string') ?? null
  const controlVersion = typeof feed.control?.version === 'string' ? feed.control.version : ''
  const control = controlPackage
    ? {
        version: controlVersion,
        platform,
        size: asFiniteNumber(controlPackage.size),
        installedBytes: asFiniteNumber(controlPackage.installed_bytes, asFiniteNumber(controlPackage.size)),
        format: typeof controlPackage.format === 'string' ? controlPackage.format : 'zip',
        sha256: typeof controlPackage.sha256 === 'string' ? controlPackage.sha256 : '',
        url: absoluteUrl(controlPackage.url),
        entry: typeof controlPackage.entry === 'string' ? controlPackage.entry : '',
      }
    : null

  let preferred = null
  for (const requirement of scan.requiredComponents) {
    const installed = findInstalledEngines(rootAbs, requirement.id, requirement.shape).find(
      (entry) => entry.valid,
    )
    if (installed !== undefined) {
      preferred = { backend: installed.backend, variant: installed.variant }
      break
    }
  }
  const gpu = await detectNvidia()
  const missingIds = new Set(scan.missingEngineComponents.map((entry) => entry.id))

  // 有控制端时按它的版本过滤引擎包；空安装根会用即将安装的控制端版本。
  const effectiveControlVersion = scan.controlOk
    ? readControlVersion(rootAbs) ?? controlVersion
    : controlVersion || readControlVersion(rootAbs)

  const components = scan.requiredComponents
    .filter((requirement) => missingIds.has(requirement.id))
    .map((requirement) => {
      let rawList = []
      if (requirement.id === 'strata-engine') {
        rawList = packages.filter((pkg) => pkg.shape === null)
      } else if (requirement.shape !== null) {
        rawList = packages.filter((pkg) => pkg.shape === requirement.shape)
      }
      const compatible = rawList.filter((pkg) => {
        if (typeof pkg.min_runtime !== 'string' || pkg.min_runtime.trim() === '') return true
        if (typeof effectiveControlVersion !== 'string' || effectiveControlVersion.trim() === '') return true
        return versionAtLeast(effectiveControlVersion, pkg.min_runtime)
      })
      const options = compatible
        .map((pkg) => toEngineOption(requirement, pkg))
        .sort((left, right) => {
          const leftPkg = compatible.find((pkg) => toEngineOption(requirement, pkg).key === left.key)
          const rightPkg = compatible.find((pkg) => toEngineOption(requirement, pkg).key === right.key)
          return (
            backendRank(leftPkg ?? left, gpu, preferred) - backendRank(rightPkg ?? right, gpu, preferred) ||
            compareVersions(right.version, left.version) ||
            variantPreference(leftPkg ?? left, gpu, preferred) -
              variantPreference(rightPkg ?? right, gpu, preferred) ||
            left.size - right.size
          )
        })
      if (options.length > 0) options[0].recommended = true
      const note =
        rawList.length > 0 && options.length === 0
          ? `当前控制端版本 ${effectiveControlVersion ?? '未知'} 低于引擎包要求的 min_runtime；需先更新控制端，插件不会自动覆盖控制端。`
          : options.length === 0
            ? `官方清单里没有当前平台 ${platform} 可用的 ${requirement.shape ?? 'engine'} 引擎包。`
            : ''
      return {
        componentId: requirement.id,
        shape: requirement.shape,
        label: componentLabel(requirement.id, requirement.shape),
        installed: false,
        recommendedKey: options[0]?.key ?? null,
        options,
        note,
      }
    })

  const needControl = !scan.controlOk
  const controlBlocked = needControl && scan.controlDirExists
  const platformSupported = packages.length > 0 || controlPackage !== null

  return {
    root: rootAbs,
    platform,
    platformSupported,
    gpu,
    scan,
    components,
    control: {
      needed: needControl,
      canInstall: needControl && !controlBlocked,
      dirExists: scan.controlDirExists,
      installedVersion: scan.controlOk ? readControlVersion(rootAbs) : null,
      package: control,
      blockedReason: controlBlocked
        ? '控制端目录已存在但不完整；为避免覆盖本地文件，插件不会自动重装控制端。请手动修复该目录后重新扫描。'
        : '',
    },
    feedGeneratedAt: typeof feed.generated_at === 'string' ? feed.generated_at : null,
  }
}

/** 供设置页读取：当前缺失项对应的官方可选包与推荐项。 */
export async function listOptions(root) {
  const rootAbs = resolve(String(root ?? ''))
  if (!isDir(rootAbs)) throw new EnvError(400, `目录不存在：${rootAbs}`)
  const feed = await loadFeed()
  return buildOptions(rootAbs, feed)
}

function percentOf(job) {
  if (!job.totalBytes || job.totalBytes <= 0) return 0
  return Math.max(0, Math.min(100, Math.floor((job.completedBytes * 100) / job.totalBytes)))
}

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function downloadFile(url, dest, { expectedSha256, expectedSize, onProgress }) {
  let response
  try {
    response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(60 * 60 * 1000),
      headers: { 'user-agent': 'dsh-strata-local/0.1' },
    })
  } catch (error) {
    throw new EnvError(502, `下载失败：${error?.message ?? error}`)
  }
  if (!response.ok) throw new EnvError(502, `下载失败：HTTP ${response.status}`)
  if (response.body === null) throw new EnvError(502, '下载失败：响应体为空')
  const lengthHeader = response.headers.get('content-length')
  if (
    typeof expectedSize === 'number' &&
    expectedSize > 0 &&
    lengthHeader !== null &&
    Number(lengthHeader) !== expectedSize
  ) {
    throw new EnvError(502, `下载大小与官方清单不符（${lengthHeader} ≠ ${expectedSize}）`)
  }
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      hash.update(chunk)
      if (typeof onProgress === 'function') onProgress(bytes)
      callback(null, chunk)
    },
  })
  await mkdir(dirname(dest), { recursive: true })
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(dest))
  if (typeof expectedSize === 'number' && expectedSize > 0 && bytes !== expectedSize) {
    throw new EnvError(502, `下载字节数与官方清单不符（${bytes} ≠ ${expectedSize}）`)
  }
  const digest = hash.digest('hex')
  if (typeof expectedSha256 === 'string' && expectedSha256 !== '' && digest !== expectedSha256) {
    throw new EnvError(502, `SHA-256 校验失败（${basename(dest)}）`)
  }
  return { bytes, sha256: digest }
}

function resolveTar() {
  if (process.platform === 'win32') {
    const windowsTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    if (isFile(windowsTar)) return windowsTar
  }
  return 'tar'
}

async function listArchive(archive, format) {
  const options = { timeout: 120_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
  if (process.platform === 'win32') {
    return (await execFileAsync(resolveTar(), ['-tf', archive], options)).stdout
      .split(/\r?\n/)
      .filter((entry) => entry.trim() !== '')
  }
  if (format === 'zip') {
    return (await execFileAsync('unzip', ['-Z1', archive], options)).stdout
      .split(/\r?\n/)
      .filter((entry) => entry.trim() !== '')
  }
  return (await execFileAsync('tar', ['-tzf', archive], options)).stdout
    .split(/\r?\n/)
    .filter((entry) => entry.trim() !== '')
}

function assertArchiveEntries(entries) {
  for (const entry of entries) {
    if (!isSafeRelative(entry)) {
      throw new EnvError(502, `压缩包包含不安全路径：${entry}`)
    }
  }
}

async function extractArchive(archive, format, dest) {
  const entries = await listArchive(archive, format)
  assertArchiveEntries(entries)
  await mkdir(dest, { recursive: true })
  const options = { timeout: 20 * 60 * 1000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
  if (format === 'zip') {
    if (process.platform === 'win32') {
      try {
        await execFileAsync(resolveTar(), ['-xf', archive, '-C', dest], options)
      } catch {
        const ps = (value) => String(value).replace(/'/g, "''")
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Expand-Archive -LiteralPath '${ps(archive)}' -DestinationPath '${ps(dest)}' -Force`,
          ],
          options,
        )
      }
    } else {
      await execFileAsync('unzip', ['-q', '-o', archive, '-d', dest], options)
    }
    return
  }
  if (format === 'tar.gz' || format === 'tgz') {
    await execFileAsync(resolveTar(), ['-xzf', archive, '-C', dest], options)
    return
  }
  throw new EnvError(502, `不支持的压缩格式：${format}`)
}

async function findManifestDir(dir, depth = 0) {
  if (isFile(join(dir, 'engine-component.json'))) return dir
  if (depth >= 2) return null
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findManifestDir(join(dir, entry.name), depth + 1)
    if (found !== null) return found
  }
  return null
}

function validateControlStage(stage) {
  const required = ['strata.py', 'serve/server.py']
  if (process.platform === 'win32') {
    required.push('bin/strata.cmd', 'python/python.exe')
  }
  for (const relativePath of required) {
    if (!isFile(join(stage, ...relativePath.split('/')))) {
      throw new EnvError(500, `控制端压缩包内容不完整：缺少 ${relativePath}`)
    }
  }
  if (!isFile(join(stage, 'VERSION'))) {
    throw new EnvError(500, '控制端压缩包内容不完整：缺少 VERSION')
  }
}

async function validateEngineManifest(manifestDir, expectedManifestSha, pkg, componentId, onProgress) {
  const manifestPath = join(manifestDir, 'engine-component.json')
  const manifestBytes = await readFile(manifestPath)
  const actualManifestSha = createHash('sha256').update(manifestBytes).digest('hex')
  if (expectedManifestSha && actualManifestSha !== expectedManifestSha) {
    throw new EnvError(500, 'engine-component.json 的 SHA-256 与官方清单不符')
  }
  let manifest
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new EnvError(500, 'engine-component.json 不是有效 JSON')
  }
  if (manifest?.id !== componentId) {
    throw new EnvError(500, `引擎清单 id 不匹配：期望 ${componentId}，实际 ${manifest?.id ?? '缺失'}`)
  }
  if (manifest.version !== pkg.version || manifest.platform !== pkg.platform) {
    throw new EnvError(500, '引擎清单的版本或平台与官方下载项不符')
  }
  if (manifest.backend !== pkg.backend) {
    throw new EnvError(500, '引擎清单的 backend 与官方下载项不符')
  }
  if (pkg.variant && typeof manifest.variant === 'string' && manifest.variant !== pkg.variant) {
    throw new EnvError(500, '引擎清单的 variant 与官方下载项不符')
  }
  if (pkg.buildId && typeof manifest.build_id === 'string' && manifest.build_id !== pkg.buildId) {
    throw new EnvError(500, '引擎清单的 build_id 与官方下载项不符')
  }
  if (!isSafeRelative(manifest.entrypoint) || !isFile(join(manifestDir, manifest.entrypoint))) {
    throw new EnvError(500, '引擎清单的入口程序缺失')
  }
  const files = Array.isArray(manifest.files) ? manifest.files : []
  if (files.length === 0) throw new EnvError(500, '引擎清单没有文件列表')
  const seen = new Set()
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    if (file === null || typeof file !== 'object' || !isSafeRelative(file.path)) {
      throw new EnvError(500, `引擎清单包含不安全路径：${file?.path ?? '缺失'}`)
    }
    const normalizedPath = file.path.replace(/\\/g, '/')
    if (seen.has(normalizedPath)) throw new EnvError(500, `引擎清单包含重复文件：${file.path}`)
    seen.add(normalizedPath)
    const abs = join(manifestDir, ...file.path.split(/[\\/]/))
    const info = await stat(abs).catch(() => null)
    if (info === null || !info.isFile()) {
      throw new EnvError(500, `引擎文件缺失：${file.path}`)
    }
    if (typeof file.bytes === 'number' && isFinite(file.bytes) && info.size !== file.bytes) {
      throw new EnvError(500, `引擎文件大小不符：${file.path}`)
    }
    if (typeof file.sha256 === 'string' && file.sha256 !== '') {
      const actual = await sha256File(abs)
      if (actual !== file.sha256.toLowerCase()) {
        throw new EnvError(500, `引擎文件 SHA-256 校验失败：${file.path}`)
      }
    }
    if (typeof onProgress === 'function') onProgress(index + 1, files.length, file.path)
  }
  return manifest
}

async function assertDiskSpace(root, bytesNeeded) {
  try {
    const space = await statfs(root)
    const free = asFiniteNumber(Number(space.bavail) * Number(space.bsize))
    if (bytesNeeded > free) {
      throw new EnvError(
        507,
        `磁盘空间不足：需要约 ${formatBytes(bytesNeeded)}，当前可用 ${formatBytes(free)}`,
      )
    }
  } catch (error) {
    if (error instanceof EnvError) throw error
    // 某些文件系统不支持 statfs；不阻塞下载，后续写入失败会给出真实错误。
  }
}

let activeJob = null

/** 供状态路由读取；返回当前/最近任务快照。 */
export function getDownloadJob() {
  return activeJob === null ? null : { ...activeJob, result: activeJob.result ?? null }
}

/**
 * 开始下载并安装缺失的官方引擎文件。立即返回 job，实际下载在后台进行，
 * 设置页通过 getDownloadJob() 轮询进度。
 */
export async function startInstall({ root, selections } = {}) {
  if (typeof root !== 'string' || root.trim() === '') throw new EnvError(400, '请提供 STRATA 引擎目录')
  const rootAbs = resolve(root.trim())
  if (!isDir(rootAbs)) throw new EnvError(400, `目录不存在：${rootAbs}`)
  if (activeJob !== null && activeJob.state === 'running') {
    throw new EnvError(409, '已有下载任务正在进行，请等待完成后再试')
  }
  const safeSelections =
    selections !== null && typeof selections === 'object' && !Array.isArray(selections)
      ? { ...selections }
      : {}
  const job = {
    jobId: randomBytes(8).toString('hex'),
    state: 'running',
    phase: 'preparing',
    label: '正在读取官方引擎清单…',
    root: rootAbs,
    currentFile: null,
    completedBytes: 0,
    totalBytes: 0,
    percent: 0,
    filesDone: 0,
    filesTotal: 0,
    message: '',
    error: null,
    result: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  }
  activeJob = job
  void runInstallJob(job, rootAbs, safeSelections)
    .catch((error) => {
      job.state = 'error'
      job.phase = 'error'
      job.label = '下载失败'
      job.currentFile = null
      job.error = error instanceof Error ? error.message : String(error)
      job.finishedAt = new Date().toISOString()
    })
    .finally(() => {
      if (job.finishedAt === null) job.finishedAt = new Date().toISOString()
    })
  return { ...job }
}

async function runInstallJob(job, rootAbs, selections) {
  let tempDir = null
  try {
    const feed = await loadFeed({ force: true })
    const options = await buildOptions(rootAbs, feed)
    if (!options.platformSupported) {
      throw new EnvError(502, `官方引擎清单里没有当前平台 ${options.platform} 的可用包`)
    }

    let controlTask = null
    if (options.control.needed) {
      if (!options.control.package) {
        throw new EnvError(502, '官方清单里没有当前平台的控制端包')
      }
      if (options.control.dirExists) {
        throw new EnvError(409, options.control.blockedReason || '控制端目录已存在但不完整，未自动重装')
      }
      controlTask = options.control.package
    }

    const selectedPackages = []
    for (const component of options.components) {
      const selectedKey =
        typeof selections[component.componentId] === 'string' && selections[component.componentId] !== ''
          ? selections[component.componentId]
          : component.recommendedKey
      const pkg = component.options.find((option) => option.key === selectedKey)
      if (pkg === undefined) {
        throw new EnvError(
          400,
          `组件 ${component.componentId} 没有匹配的所选引擎包${component.note ? `：${component.note}` : ''}`,
        )
      }
      selectedPackages.push({ component, pkg })
    }
    if (controlTask === null && selectedPackages.length === 0) {
      const hints = options.components
        .map((component) => component.note)
        .filter((note) => typeof note === 'string' && note !== '')
      throw new EnvError(
        409,
        hints.length > 0 ? hints.join('；') : '没有需要下载的缺失引擎文件',
      )
    }

    let totalSize = controlTask === null ? 0 : controlTask.size
    let installedBytes = controlTask === null ? 0 : controlTask.installedBytes
    for (const { pkg } of selectedPackages) {
      totalSize += pkg.size
      installedBytes += pkg.installedBytes
    }
    job.totalBytes = totalSize
    job.filesTotal = (controlTask === null ? 0 : 1) + selectedPackages.length
    job.completedBytes = 0
    job.filesDone = 0
    job.percent = 0
    await assertDiskSpace(
      rootAbs,
      Math.ceil((totalSize + installedBytes) * 1.15) + 256 * 1024 * 1024,
    )

    tempDir = await mkdtemp(join(rootAbs, '.strata-env-'))
    let baseCompleted = 0
    const installed = []

    if (controlTask !== null) {
      job.phase = 'download'
      job.label = '下载控制端…'
      job.currentFile = `控制端 ${controlTask.version}（${formatBytes(controlTask.size)}）`
      const archive = join(tempDir, safeArchiveName(controlTask.url, 'strata-control.zip'))
      await downloadFile(controlTask.url, archive, {
        expectedSha256: controlTask.sha256,
        expectedSize: controlTask.size,
        onProgress: (bytes) => {
          job.completedBytes = baseCompleted + bytes
          job.percent = percentOf(job)
        },
      })
      job.phase = 'extract'
      job.label = '解压控制端…'
      const stage = join(tempDir, 'control-stage')
      await extractArchive(archive, controlTask.format || 'zip', stage)
      validateControlStage(stage)
      const dirName = controlDirName(controlTask.version) ?? '_control0177'
      const dest = join(rootAbs, dirName)
      if (existsSync(dest)) throw new EnvError(409, `控制端目录在安装期间出现：${dest}`)
      await rename(stage, dest)
      baseCompleted += controlTask.size
      job.completedBytes = baseCompleted
      job.filesDone += 1
      job.percent = percentOf(job)
      installed.push({
        componentId: 'strata-control',
        version: controlTask.version,
        dir: dest,
        bytes: controlTask.installedBytes,
      })
    }

    for (let index = 0; index < selectedPackages.length; index += 1) {
      const { component, pkg } = selectedPackages[index]
      job.phase = 'download'
      job.label = `下载 ${component.label}…`
      job.currentFile = `${component.componentId} ${pkg.version}（${pkg.variant || pkg.backend}）`
      const fallback =
        pkg.format === 'zip' ? `${component.componentId}-${index}.zip` : `${component.componentId}-${index}.tar.gz`
      const archive = join(tempDir, safeArchiveName(pkg.url, fallback))
      await downloadFile(pkg.url, archive, {
        expectedSha256: pkg.sha256,
        expectedSize: pkg.size,
        onProgress: (bytes) => {
          job.completedBytes = baseCompleted + bytes
          job.percent = percentOf(job)
        },
      })
      job.phase = 'verify'
      job.label = `解压并校验 ${component.componentId}…`
      const stage = join(tempDir, `engine-stage-${index}`)
      await extractArchive(archive, pkg.format || 'tar.gz', stage)
      const manifestDir = await findManifestDir(stage)
      if (manifestDir === null) {
        throw new EnvError(500, `${component.componentId} 引擎包内未找到 engine-component.json`)
      }
      await validateEngineManifest(
        manifestDir,
        pkg.manifestSha256,
        pkg,
        component.componentId,
        (done, total) => {
          job.label = `校验 ${component.componentId} 文件 ${done}/${total}…`
        },
      )
      const folderName = `${pkg.version}-${pkg.platform}-${pkg.backend}${
        pkg.variant === '' ? '' : `-${pkg.variant}`
      }`
      const dest =
        component.shape !== null
          ? join(rootAbs, 'components', 'shapes', component.shape, 'engine', folderName)
          : join(rootAbs, 'components', 'engine', folderName)
      if (existsSync(dest)) {
        throw new EnvError(409, `引擎目录已存在：${dest}（不覆盖已有安装）`)
      }
      await mkdir(dirname(dest), { recursive: true })
      await rename(manifestDir, dest)
      baseCompleted += pkg.size
      job.completedBytes = baseCompleted
      job.filesDone += 1
      job.percent = percentOf(job)
      installed.push({
        componentId: component.componentId,
        version: pkg.version,
        dir: dest,
        bytes: pkg.installedBytes,
        backend: pkg.backend,
        variant: pkg.variant,
      })
    }

    job.state = 'done'
    job.phase = 'done'
    job.label = '下载与安装完成'
    job.currentFile = null
    job.percent = 100
    job.message = '引擎文件已安装，请重新扫描确认'
    job.result = {
      installed,
      controlInstalled: controlTask !== null,
    }
  } finally {
    if (tempDir !== null) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

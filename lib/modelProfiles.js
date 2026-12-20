/**
 * 多模型档案（profile）管理。
 *
 * 一个 profile = 一个 STRATA run config（`configs/*.json`）加上该模型自己的一整套
 * 推理/引擎参数。profile 存在插件的数据目录里，不污染宿主的扁平 Config（宿主的
 * Config 只能放标量字段，放不下"每模型一份参数"这种表）。
 *
 * 边界：这里只读文件（config json / 模型文件是否存在），从不加载模型或启动引擎。
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

export const MODEL_REQUEST_KEYS = [
  'temperature',
  'topP',
  'topK',
  'minP',
  'presencePenalty',
  'frequencyPenalty',
  'repeatPenalty',
  'seed',
  'stopSequences',
  'exposeReasoning',
  'disableThinking',
]

export const MODEL_ENGINE_KEYS = [
  'engineKv',
  'engineMaxContext',
  'engineKvResident',
  'enginePrefill',
  'enginePromptCache',
  'engineExpertCache',
  'engineSpec',
  'engineDraftConf',
  'engineDraftCap',
  'engineVramReserveMib',
  'engineExpertPlacement',
  'engineVision',
  'engineDraft',
  'engineRopeScaling',
  'engineRopeScale',
  'engineLoopPasses',
  'engineBatch',
  'engineSlots',
  'engineTemperature',
  'engineTopP',
  'engineTopK',
  'engineMinP',
  'engineRepeatPenalty',
  'engineSeed',
  'engineExtraArgs',
]

const ALL_PARAM_KEYS = new Set([...MODEL_REQUEST_KEYS, ...MODEL_ENGINE_KEYS])
const REGISTRY_FILE = 'model-profiles.json'

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** 与 lib/engine.js 的默认挑配置逻辑保持一致（这里不 import 它，避免循环依赖）。 */
function defaultConfigFile(strataRoot, preferred) {
  if (typeof preferred === 'string' && preferred !== '' && existsSync(preferred)) return preferred
  const dir = join(strataRoot, 'configs')
  let names
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith('.json') && !name.endsWith('.dsh.json'))
      .sort()
  } catch {
    return undefined
  }
  if (names.length === 0) return undefined
  const preferredName = names.find((name) => /ud-q4_k_m/i.test(name))
  const chosen = preferredName ?? names.find((name) => /ud-q4/i.test(name)) ?? names[0]
  return join(dir, chosen)
}

function paramsFromConfig(config) {
  const params = {}
  for (const key of MODEL_REQUEST_KEYS) params[key] = config[key]
  for (const key of MODEL_ENGINE_KEYS) params[key] = config[key]
  return params
}

function slugify(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug === '' ? 'model' : slug
}

function profileFromConfig(config, configFile, parsed) {
  const modelName =
    typeof parsed?.model_name === 'string' && parsed.model_name !== ''
      ? parsed.model_name
      : basename(configFile).replace(/\.json$/i, '')
  const paths = collectConfigPaths(parsed)
  const available = paths.length === 0 || paths.every((path) => existsSync(path))
  return {
    id: slugify(modelName),
    label:
      typeof parsed?.display_name === 'string' && parsed.display_name !== ''
        ? parsed.display_name
        : modelName,
    modelName,
    configFile,
    modelDir:
      typeof parsed?.own_gguf_dir === 'string' && parsed.own_gguf_dir !== ''
        ? parsed.own_gguf_dir
        : typeof parsed?.custom_source === 'string'
          ? parsed.custom_source
          : '',
    family: typeof parsed?.base_family === 'string' ? parsed.base_family : typeof parsed?.arch === 'string' ? parsed.arch : '',
    baseModel: typeof parsed?.base_model === 'string' ? parsed.base_model : '',
    available,
    params: paramsFromConfig(config),
  }
}

function normalizeRegistry(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 1, modelDir: '', activeId: '', profiles: [] }
  }
  return {
    version: 1,
    modelDir: typeof raw.modelDir === 'string' ? raw.modelDir : '',
    activeId: typeof raw.activeId === 'string' ? raw.activeId : '',
    profiles: Array.isArray(raw.profiles)
      ? raw.profiles.filter((profile) => profile !== null && typeof profile === 'object' && typeof profile.id === 'string')
      : [],
  }
}

/**
 * 读 registry；如果没有 registry 但有现成的单模型 config，就以它初始化一个
 * 兼容 profile（不在读的时候落盘，第一次写操作时才保存）。
 */
export function loadRegistry(baseConfig, options = {}) {
  const path = join(baseConfig.dataDir, REGISTRY_FILE)
  let registry = normalizeRegistry(readJsonFile(path))
  if (registry.profiles.length === 0 && options.bootstrap !== false) {
    const configFile = defaultConfigFile(baseConfig.strataRoot, baseConfig.configFile)
    if (configFile !== undefined) {
      const parsed = readJsonFile(configFile)
      if (parsed !== undefined && typeof parsed === 'object') {
        const profile = profileFromConfig(baseConfig, configFile, parsed)
        registry.profiles.push(profile)
        registry.activeId = profile.id
      }
    }
  }
  if (registry.activeId === '' || !registry.profiles.some((profile) => profile.id === registry.activeId)) {
    const firstAvailable = registry.profiles.find((profile) => profile.available !== false)
    registry.activeId = firstAvailable?.id ?? registry.profiles[0]?.id ?? ''
  }
  return registry
}

export function saveRegistry(baseConfig, registry) {
  const path = join(baseConfig.dataDir, REGISTRY_FILE)
  mkdirSync(baseConfig.dataDir, { recursive: true })
  const temp = `${path}.tmp-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  renameSync(temp, path)
  return path
}

export function registryInfo(baseConfig) {
  const registry = loadRegistry(baseConfig)
  return {
    modelDir: registry.modelDir || baseConfig.modelDir || '',
    activeId: registry.activeId,
    profiles: registry.profiles,
  }
}

function collectConfigPaths(parsed) {
  const paths = []
  for (const key of ['own_gguf_dir', 'custom_source']) {
    if (typeof parsed[key] === 'string' && parsed[key] !== '') paths.push(parsed[key])
  }
  const args = Array.isArray(parsed.args) ? parsed.args : []
  const valueFlags = new Set([
    '--native',
    '--native-dense-gguf',
    '--ple-gguf',
    '--expert-profile',
    '--pack',
    '--mmproj',
    '--draft-model',
  ])
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (typeof token !== 'string') continue
    if (valueFlags.has(token) && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--')) {
      paths.push(args[i + 1])
      i += 1
    }
  }
  return paths
}

function isInside(path, folder) {
  try {
    const rel = relative(resolve(folder), resolve(path)).toLowerCase()
    return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[a-z]:/i.test(rel))
  } catch {
    return false
  }
}

function configExeSupported(parsed) {
  const exe = parsed?.exe
  if (typeof exe !== 'string' || exe === '') return false
  if (exe === 'component:strata-q4-lite') return true
  // 显式 exe 路径只有真的存在于磁盘上才算可用。
  return existsSync(exe)
}

/**
 * 扫描 `<strataRoot>/configs/*.json`，挑出模型文件位于 modelFolder 之下、
 * 且该 config 对应的引擎组件可用的模型候选。
 */
export function scanModelConfigs(strataRoot, modelFolder) {
  const folder = String(modelFolder ?? '').trim()
  if (folder === '') {
    const error = new Error('请先填写模型文件夹位置')
    error.status = 400
    throw error
  }
  let folderOk = false
  try {
    folderOk = statSync(folder).isDirectory()
  } catch {
    folderOk = false
  }
  if (!folderOk) {
    const error = new Error(`模型文件夹不存在或不是目录：${folder}`)
    error.status = 400
    throw error
  }

  const dir = join(strataRoot, 'configs')
  let names = []
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith('.json') && !name.endsWith('.dsh.json'))
      .sort()
  } catch {
    names = []
  }

  const matched = []
  const unsupported = []
  const usedIds = new Set()

  for (const name of names) {
    const configFile = join(dir, name)
    const parsed = readJsonFile(configFile)
    if (parsed === undefined || parsed === null || typeof parsed !== 'object') continue
    const modelName =
      typeof parsed.model_name === 'string' && parsed.model_name !== ''
        ? parsed.model_name
        : basename(configFile).replace(/\.json$/i, '')
    const paths = collectConfigPaths(parsed)
    if (paths.length === 0) continue
    if (!paths.some((path) => isInside(path, folder))) continue
    if (!configExeSupported(parsed)) {
      unsupported.push({ configFile, modelName, reason: '该配置的引擎组件不是当前插件支持的 q4-lite 或未安装' })
      continue
    }

    const missing = []
    for (const path of [...new Set(paths)]) {
      if (!existsSync(path)) missing.push(path)
    }
    let id = slugify(modelName || basename(name))
    if (usedIds.has(id)) {
      let suffix = 2
      while (usedIds.has(`${id}-${suffix}`)) suffix += 1
      id = `${id}-${suffix}`
    }
    usedIds.add(id)
    matched.push({
      id,
      label:
        typeof parsed.display_name === 'string' && parsed.display_name !== ''
          ? parsed.display_name
          : modelName,
      modelName,
      configFile,
      modelDir:
        typeof parsed.own_gguf_dir === 'string' && parsed.own_gguf_dir !== ''
          ? parsed.own_gguf_dir
          : typeof parsed.custom_source === 'string'
            ? parsed.custom_source
            : folder,
      family:
        typeof parsed.base_family === 'string'
          ? parsed.base_family
          : typeof parsed.arch === 'string'
            ? parsed.arch
            : '',
      baseModel: typeof parsed.base_model === 'string' ? parsed.base_model : '',
      available: missing.length === 0,
      missing,
    })
  }

  return {
    root: strataRoot,
    modelDir: folder,
    configsScanned: names.length,
    matched,
    unsupported,
  }
}

/** 把扫描到的可用模型加入 registry；已有 profile 的参数保持不变。 */
export function registerCandidates(baseConfig, { modelDir, candidates }) {
  const registry = loadRegistry(baseConfig)
  registry.modelDir = typeof modelDir === 'string' ? modelDir : registry.modelDir
  let added = 0
  let updated = 0
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (candidate === null || typeof candidate !== 'object') continue
    const existing =
      registry.profiles.find((profile) => profile.configFile === candidate.configFile) ??
      registry.profiles.find((profile) => profile.id === candidate.id)
    if (candidate?.available !== true) {
      // 已注册的模型后来文件被删掉了：保留档案（参数还在），但标记不可用。
      if (existing !== undefined) {
        existing.available = false
        updated += 1
      }
      continue
    }
    if (existing !== undefined) {
      existing.label = candidate.label
      existing.modelName = candidate.modelName
      existing.configFile = candidate.configFile
      existing.modelDir = candidate.modelDir
      existing.family = candidate.family
      existing.baseModel = candidate.baseModel
      existing.available = true
      updated += 1
    } else {
      registry.profiles.push({
        id: candidate.id,
        label: candidate.label,
        modelName: candidate.modelName,
        configFile: candidate.configFile,
        modelDir: candidate.modelDir,
        family: candidate.family,
        baseModel: candidate.baseModel,
        available: true,
        params: paramsFromConfig(baseConfig),
      })
      added += 1
    }
  }
  if (registry.activeId === '' || !registry.profiles.some((profile) => profile.id === registry.activeId)) {
    registry.activeId = registry.profiles.find((profile) => profile.available !== false)?.id ?? registry.profiles[0]?.id ?? ''
  }
  saveRegistry(baseConfig, registry)
  return { registry, added, updated }
}

export function updateProfileParams(baseConfig, id, patch) {
  const registry = loadRegistry(baseConfig)
  const profile = registry.profiles.find((item) => item.id === id)
  if (profile === undefined) {
    const error = new Error(`没有找到模型档案：${id}`)
    error.status = 404
    throw error
  }
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    const error = new Error('params 必须是对象')
    error.status = 400
    throw error
  }
  const params = profile.params !== null && typeof profile.params === 'object' ? { ...profile.params } : {}
  let changed = 0
  for (const [key, value] of Object.entries(patch)) {
    if (!ALL_PARAM_KEYS.has(key)) continue
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue
    params[key] = value
    changed += 1
  }
  profile.params = params
  saveRegistry(baseConfig, registry)
  return { profile, changed }
}

export function setActiveProfile(baseConfig, id) {
  const registry = loadRegistry(baseConfig)
  const profile = registry.profiles.find((item) => item.id === id)
  if (profile === undefined) {
    const error = new Error(`没有找到模型档案：${id}`)
    error.status = 404
    throw error
  }
  registry.activeId = profile.id
  saveRegistry(baseConfig, registry)
  return registry
}

export function findProfile(registry, idOrName) {
  if (typeof idOrName === 'string' && idOrName !== '') {
    const direct = registry.profiles.find((profile) => profile.id === idOrName)
    if (direct !== undefined) return direct
    const byName = registry.profiles.find((profile) => profile.modelName === idOrName)
    if (byName !== undefined) return byName
  }
  const active = registry.profiles.find((profile) => profile.id === registry.activeId)
  if (active !== undefined) return active
  return registry.profiles.find((profile) => profile.available !== false) ?? registry.profiles[0]
}

/** 合并全局 config 与某个 profile 的参数，得到该模型实际使用的配置对象。 */
export function configForProfile(baseConfig, profile) {
  if (profile === null || profile === undefined) return baseConfig
  const merged = { ...baseConfig }
  if (profile.params !== null && typeof profile.params === 'object') {
    for (const key of ALL_PARAM_KEYS) {
      if (profile.params[key] !== undefined) merged[key] = profile.params[key]
    }
  }
  if (typeof profile.configFile === 'string' && profile.configFile !== '') merged.configFile = profile.configFile
  merged.profileId = profile.id
  return merged
}

/** 当前 active profile 对应的运行配置；没有 profile 时退回旧行为。 */
export function activeProfileConfig(baseConfig) {
  const registry = loadRegistry(baseConfig)
  const profile = findProfile(registry, registry.activeId)
  return { profile, config: configForProfile(baseConfig, profile) }
}

export function profileLookup(baseConfig, modelId) {
  const registry = loadRegistry(baseConfig)
  return findProfile(registry, modelId)
}

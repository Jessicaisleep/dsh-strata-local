/**
 * 派生引擎配置：把设置页的「引擎参数」落到一份 config json 副本上。
 *
 * 为什么必须这么做：
 *   server.py 的 `--config` 是一个 json，里面的 `args` 数组是**原样**传给
 *   strata-q4-lite.exe 的。server.py 自己没有 `--kv` / `--expert-cache` /
 *   `--spec` 这类开关（`server.py --help` 里没有），所以想改引擎侧的参数，
 *   只能改这份 json —— 直接改用户的原始文件是不可接受的（既破坏他的手写
 *   配置，也没法回滚）。
 *
 * 所以这里读原 json、只覆盖 `args` 里被显式指定的那几条、写到
 * `<dataDir>/derived/` 下，再把这个副本路径交给 server.py。
 *
 * 约定（很重要，和 config.js 的默认值配套）：
 *   - 空串 '' 表示「不动原来那条」；
 *   - -1 / -2 表示「不动」；
 *   - 数字 0 对某些字段是合法值（比如 seed 的 -1、expertCache 的 0），
 *     所以「不动」的哨兵必须比合法值更小，不能复用 0。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** 把 `--flag value` 的值改掉 / 追加 / 删除（value === undefined 删除）。 */
function setFlagValue(args, flag, value) {
  const index = args.indexOf(flag)
  const hasValue = index >= 0 && index + 1 < args.length && !args[index + 1].startsWith('--')
  if (index < 0) {
    if (value !== undefined) args.push(flag, String(value))
    return
  }
  if (value === undefined) {
    args.splice(index, hasValue ? 2 : 1)
    return
  }
  if (hasValue) args[index + 1] = String(value)
  else args.splice(index + 1, 0, String(value))
}

/** 开关型参数（没有值）：on 为真则追加，为假则删除。 */
function setSwitch(args, flag, on) {
  const index = args.indexOf(flag)
  if (on && index < 0) args.push(flag)
  if (!on && index >= 0) args.splice(index, 1)
}

/** 哨兵：小于等于该值代表「设置页没要求改」。 */
const UNSET_NEG = -1
/** seed 的合法值是 -1，所以它单独用 -2 当哨兵。 */
const UNSET_SEED = -2

/**
 * 按设置页字段覆盖 `args`。
 * @param {string[]} args 原始 args（会被原地修改）
 * @param {object} config resolveConfig 的结果
 * @returns {{changed: string[], touched: string[]}} changed 给人看，touched 是裸 flag 名
 */
function applyArgs(args, config) {
  const changed = []
  // 插件真正动过的裸 flag（`--kv`、`--spec` …）。用来把它们从原配置的
  // user_args 里摘掉 —— 见 buildEngineConfig 里的说明。
  const touched = []
  const note = (name, flag) => {
    changed.push(name)
    if (flag !== undefined) touched.push(flag)
  }

  if (config.engineKv !== '') {
    setFlagValue(args, '--kv', config.engineKv)
    note(`--kv ${config.engineKv}`, '--kv')
  }
  if (config.engineMaxContext > 0) {
    setFlagValue(args, '--max-context', config.engineMaxContext)
    note(`--max-context ${config.engineMaxContext}`, '--max-context')
  }
  if (config.engineKvResident > 0) {
    setFlagValue(args, '--kv-resident', config.engineKvResident)
    note(`--kv-resident ${config.engineKvResident}`, '--kv-resident')
  }
  if (config.enginePrefill !== '') {
    setFlagValue(args, '--prefill', config.enginePrefill)
    note(`--prefill ${config.enginePrefill}`, '--prefill')
  }
  if (config.enginePromptCache >= 0) {
    setFlagValue(args, '--prompt-cache', config.enginePromptCache)
    note(`--prompt-cache ${config.enginePromptCache}`, '--prompt-cache')
  }
  if (config.engineExpertCache !== '') {
    setFlagValue(args, '--expert-cache', config.engineExpertCache)
    note(`--expert-cache ${config.engineExpertCache}`, '--expert-cache')
  }
  if (config.engineSpec >= 0) {
    setFlagValue(args, '--spec', config.engineSpec)
    note(`--spec ${config.engineSpec}`, '--spec')
  }
  if (config.engineDraftConf > 0) {
    setFlagValue(args, '--draft-conf', config.engineDraftConf)
    note(`--draft-conf ${config.engineDraftConf}`, '--draft-conf')
  }
  if (config.engineDraftCap > 0) {
    setFlagValue(args, '--draft-cap', config.engineDraftCap)
    note(`--draft-cap ${config.engineDraftCap}`, '--draft-cap')
  }
  if (config.engineVramReserveMib >= 0) {
    setFlagValue(args, '--vram-reserve-mib', config.engineVramReserveMib)
    note(`--vram-reserve-mib ${config.engineVramReserveMib}`, '--vram-reserve-mib')
  }
  if (config.engineRopeScaling !== '') {
    setFlagValue(args, '--rope-scaling', config.engineRopeScaling)
    note(`--rope-scaling ${config.engineRopeScaling}`, '--rope-scaling')
  }
  if (config.engineRopeScale > 0) {
    setFlagValue(args, '--rope-scale', config.engineRopeScale)
    note(`--rope-scale ${config.engineRopeScale}`, '--rope-scale')
  }
  if (config.engineLoopPasses > 0) {
    setFlagValue(args, '--loop-passes', config.engineLoopPasses)
    note(`--loop-passes ${config.engineLoopPasses}`, '--loop-passes')
  }
  if (config.engineBatch > 0) {
    setFlagValue(args, '--batch', config.engineBatch)
    note(`--batch ${config.engineBatch}`, '--batch')
  }
  if (config.engineSlots > 1) {
    setFlagValue(args, '--slots', config.engineSlots)
    note(`--slots ${config.engineSlots}`, '--slots')
  }
  if (config.engineTemperature >= 0) {
    setFlagValue(args, '--temperature', config.engineTemperature)
    note(`--temperature ${config.engineTemperature}`, '--temperature')
  }
  if (config.engineTopP > 0) {
    setFlagValue(args, '--top-p', config.engineTopP)
    note(`--top-p ${config.engineTopP}`, '--top-p')
  }
  if (config.engineTopK > 0) {
    setFlagValue(args, '--top-k', config.engineTopK)
    note(`--top-k ${config.engineTopK}`, '--top-k')
  }
  if (config.engineMinP > 0) {
    setFlagValue(args, '--min-p', config.engineMinP)
    note(`--min-p ${config.engineMinP}`, '--min-p')
  }
  if (config.engineRepeatPenalty > 0) {
    setFlagValue(args, '--repeat-penalty', config.engineRepeatPenalty)
    note(`--repeat-penalty ${config.engineRepeatPenalty}`, '--repeat-penalty')
  }
  if (config.engineSeed !== UNSET_SEED) {
    setFlagValue(args, '--seed', config.engineSeed)
    note(`--seed ${config.engineSeed}`, '--seed')
  }

  // 专家驻留位置：resident（RAM 副本）/ mmap（交给系统页缓存）。
  if (config.engineExpertPlacement === 'resident') {
    setSwitch(args, '--mmap-experts', false)
    setSwitch(args, '--resident-experts', true)
    note('--resident-experts', '--mmap-experts')
    touched.push('--resident-experts')
  } else if (config.engineExpertPlacement === 'mmap') {
    setSwitch(args, '--resident-experts', false)
    setSwitch(args, '--mmap-experts', true)
    note('--mmap-experts', '--mmap-experts')
    touched.push('--resident-experts')
  }

  if (config.engineVision === 'on') {
    setSwitch(args, '--vision', true)
    note('--vision', '--vision')
  } else if (config.engineVision === 'off') {
    setSwitch(args, '--vision', false)
    note('--no --vision', '--vision')
  }

  return { changed, touched }
}

/**
 * 从原配置的 `user_args` 里摘掉插件已经接管的那几个 flag。
 *
 * 为什么必须做（这是实测出来的坑，不是猜测）：
 *   `serve/server.py` 的 `engine_args()` 里，`args` 之上还会叠一层
 *   `user_args` —— `strata_control/user_args.py` 的 `capture()` + `merge()`：
 *   `merge` 用 `user_args` 里同名的 flag **整组替换** `args` 里的那一组，
 *   同名 flag 以 user_args 为准（那是"人手设的，不能被生成值覆盖"的设计）。
 *
 *   本机 `configs/strata-qwen4-35b-a3b-ud-q4km.json` 里就有
 *   `"user_args": ["--vram-reserve-mib", "512"]`。所以插件把
 *   `--vram-reserve-mib` 改成别的值写进 `args` 后，启动时仍会被
 *   user_args 的 512 覆盖回去 —— 设置页那一项等于白改，且用户完全看不
 *   出来（插件日志里明明写着"覆盖了 --vram-reserve-mib"）。
 *
 *   修法：把插件动过的 flag 从派生副本的 user_args 里删掉。派生副本本身
 *   就是插件辖下的文件，改它不影响用户的原配置。
 *
 * @returns {{userArgs: string[], removed: string[]}} 摘过的新列表 + 被摘掉的 flag
 */
function dropUserArgs(userArgs, touchedFlags) {
  if (!Array.isArray(userArgs) || userArgs.length === 0) return { userArgs, removed: [] }
  const drop = new Set(touchedFlags)
  const kept = []
  const removed = []
  // 按 user_args.py 的 groups() 语义分组：一个 flag 带上它后面的值，直到下一个 --flag。
  let current = []
  const flush = () => {
    if (current.length === 0) return
    const flag = current[0].startsWith('--') ? current[0] : ''
    if (flag !== '' && drop.has(flag)) removed.push(flag)
    else kept.push(...current)
    current = []
  }
  for (const raw of userArgs) {
    const token = String(raw)
    if (token.startsWith('--')) flush()
    current.push(token)
  }
  flush()
  return { userArgs: removed.length > 0 ? kept : userArgs, removed }
}

/**
 * 生成派生配置。没有要覆盖的字段时直接返回原文件，不做多余写入。
 *
 * @returns {{path: string, derived: boolean, changed: string[], error?: string}}
 */
export function buildEngineConfig(config, baseConfigFile) {
  const noop = { path: baseConfigFile, derived: false, changed: [] }
  if (typeof baseConfigFile !== 'string' || baseConfigFile === '') return noop

  // 先看有没有任何需要覆盖的字段，没有就不写文件。
  const wants =
    config.engineKv !== '' ||
    config.engineMaxContext > 0 ||
    config.engineKvResident > 0 ||
    config.enginePrefill !== '' ||
    config.enginePromptCache >= 0 ||
    config.engineExpertCache !== '' ||
    config.engineSpec >= 0 ||
    config.engineDraftConf > 0 ||
    config.engineDraftCap > 0 ||
    config.engineVramReserveMib >= 0 ||
    config.engineRopeScaling !== '' ||
    config.engineRopeScale > 0 ||
    config.engineLoopPasses > 0 ||
    config.engineBatch > 0 ||
    config.engineSlots > 1 ||
    config.engineTemperature >= 0 ||
    config.engineTopP > 0 ||
    config.engineTopK > 0 ||
    config.engineMinP > 0 ||
    config.engineRepeatPenalty > 0 ||
    config.engineSeed !== UNSET_SEED ||
    config.engineExpertPlacement !== '' ||
    config.engineVision !== '' ||
    config.engineDraft !== ''
  if (!wants && config.engineExtraArgs === '') return noop

  let raw
  try {
    raw = readFileSync(baseConfigFile, 'utf8')
  } catch (error) {
    return { ...noop, error: `读不到原配置 ${baseConfigFile}：${error?.message ?? error}` }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ...noop, error: `原配置不是合法 JSON：${error?.message ?? error}` }
  }
  if (!Array.isArray(parsed.args)) {
    return { ...noop, error: '原配置里没有 args 数组，无法覆写引擎参数' }
  }

  const { changed, touched } = applyArgs(parsed.args, config)

  // 关键 1：把插件接管的那几个 flag 从 user_args 里摘掉，否则 server.py 启动时
  // 会用 user_args 把它们盖回旧值（见 dropUserArgs 的注释）。
  if (Array.isArray(parsed.user_args) && parsed.user_args.length > 0) {
    const { userArgs, removed } = dropUserArgs(parsed.user_args, touched)
    if (removed.length > 0) {
      if (userArgs.length > 0) parsed.user_args = userArgs
      else delete parsed.user_args
      changed.push(`user_args 摘掉 ${removed.join('、')}`)
    }
  }
  // drafting 不是 args 而是 server.py 的语义键：它决定注入 --draft dflash2 / mtp。
  if (config.engineDraft !== '') {
    if (config.engineDraft === 'none') {
      delete parsed.drafting
      changed.push('drafting=none')
    } else {
      parsed.drafting = config.engineDraft
      changed.push(`drafting=${config.engineDraft}`)
    }
    // drafting 会派生 --draft，若 user_args 里也写了 --draft 就会打架。
    if (Array.isArray(parsed.user_args) && parsed.user_args.length > 0) {
      const { userArgs, removed } = dropUserArgs(parsed.user_args, ['--draft'])
      if (removed.length > 0) {
        if (userArgs.length > 0) parsed.user_args = userArgs
        else delete parsed.user_args
        changed.push('user_args 摘掉 --draft')
      }
    }
  }

  // 端口以插件设置为准，避免两处各说各话。
  parsed.port = config.port

  if (config.engineExtraArgs !== '') {
    for (const token of splitArgs(config.engineExtraArgs)) parsed.args.push(token)
    changed.push(`extra: ${config.engineExtraArgs}`)
  }

  // 关键 2：给 args_written 打戳（必须在 args 已经完全定稿之后）。
  //
  // user_args.capture() 会把「args 里和 args_written 不一样的那几组」判定为
  // 人手改过，再经 merge 叠到 args 上 —— 也就是说，改了 args 却不更新
  // args_written，我们自己写进去的值会被当成"人手改动"。按 user_args.py 的
  // 约定（"Writers that change args call stamp"），派生副本是我们写的，
  // 就该同步这张戳，让它知道自己是最新的。
  //
  // 注意顺序：这一行必须放在所有对 parsed.args 的改动（含 engineExtraArgs）
  // 之后，否则戳和真实 args 对不上，capture 又会把差额当成手改。
  parsed.args_written = parsed.args.slice()

  const dir = join(config.dataDir, 'derived')
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    return { ...noop, error: `建不了派生目录 ${dir}：${error?.message ?? error}` }
  }

  // 同一份基准 config 可能被多个模型档案引用（例如同一文件夹里的不同量化），
  // 派生文件名必须带上档案 id，否则它们会互相覆盖。
  const profileSuffix =
    typeof config.profileId === 'string' && config.profileId !== ''
      ? `.${config.profileId.replace(/[^A-Za-z0-9._-]+/g, '_')}`
      : ''
  const name = `${basename(baseConfigFile).replace(/\.json$/i, '')}${profileSuffix}.dsh.json`
  const path = join(dir, name)
  try {
    writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ...noop, error: `写不了派生配置 ${path}：${error?.message ?? error}` }
  }

  return { path, derived: true, changed }
}

/** 极简分词：双引号内的空格不切分，引号本身去掉。 */
function splitArgs(text) {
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

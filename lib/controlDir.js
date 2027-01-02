/**
 * STRATA 终端控制端目录发现。
 *
 * 旧版本把 `_control0177` 写死，终端升级到 0.1.87 后目录变成
 * `_control0187`，扫描器便误报缺 5 项。这里按目录名 + VERSION 文件动态发现，
 * 引擎启动、环境扫描、下载落点都复用同一套规则。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readVersion(path) {
  try {
    return readFileSync(join(path, 'VERSION'), 'utf8').trim()
  } catch {
    return ''
  }
}

function parseVersion(value) {
  const match = String(value ?? '').match(/^(\d+(?:\.\d+)*)/)
  return match === null ? [] : match[1].split('.').map(Number)
}

function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * 版本号 → 控制端目录名。0.1.85 → `_control0185`，0.1.87 → `_control0187`。
 * 无法解析时返回 null，由调用方回退到已有目录名或 `_control0177`。
 */
export function controlDirName(version) {
  const [major, minor, patch = 0] = parseVersion(version)
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null
  return `_control${major}${minor}${String(patch).padStart(2, '0')}`
}

/**
 * 在安装根下找最新的控制端目录。
 * 优先带 VERSION 的目录（按版本号比较），否则按目录名里的数字取最大。
 * @returns {{name: string, path: string, version: string} | null}
 */
export function findControlDir(root) {
  const desktop = join(root, 'control')
  if (isDirectory(desktop) && isDirectory(join(desktop, 'serve')) && isDirectory(join(desktop, 'python'))) return { name: 'control', path: desktop, version: readVersion(desktop) }
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return null
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const match = /^_control(\d+)$/.exec(entry.name)
    if (match === null) continue
    const path = join(root, entry.name)
    if (!isDirectory(path)) continue
    const version = readVersion(path)
    candidates.push({ name: entry.name, path, version, numeric: Number(match[1]) })
  }
  if (candidates.length === 0) return null
  candidates.sort((left, right) => {
    const byVersion = compareVersions(right.version, left.version)
    if (byVersion !== 0) return byVersion
    return right.numeric - left.numeric
  })
  const best = candidates[0]
  return { name: best.name, path: best.path, version: best.version }
}

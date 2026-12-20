import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MODEL_ENGINE_KEYS,
  MODEL_REQUEST_KEYS,
  configForProfile,
  findProfile,
  loadRegistry,
  registerCandidates,
  scanModelConfigs,
  setActiveProfile,
  updateProfileParams,
} from '../lib/modelProfiles.js'

function baseConfig(dataDir, strataRoot) {
  const config = {
    dataDir,
    strataRoot,
    configFile: '',
    modelDir: '',
  }
  for (const key of MODEL_REQUEST_KEYS) {
    config[key] = key === 'temperature' ? 0.7 : ''
  }
  for (const key of MODEL_ENGINE_KEYS) config[key] = ''
  return config
}

function makeCase() {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-strata-profiles-'))
  const root = join(temp, 'strata')
  const models = join(temp, 'models')
  const dataDir = join(temp, 'plugin-data')
  mkdirSync(join(root, 'configs'), { recursive: true })
  mkdirSync(join(models, 'alpha'), { recursive: true })
  mkdirSync(join(models, 'beta'), { recursive: true })
  writeFileSync(join(models, 'alpha', 'model.gguf'), 'fake')
  writeFileSync(join(models, 'beta', 'model.gguf'), 'fake')
  const config = baseConfig(dataDir, root)
  return { temp, root, models, dataDir, config, cleanup: () => rmSync(temp, { recursive: true, force: true }) }
}

function writeConfig(root, name, body) {
  writeFileSync(join(root, 'configs', name), JSON.stringify(body, null, 2))
}

test('scanModelConfigs finds supported configs in the model folder and reports missing files', () => {
  const c = makeCase()
  try {
    writeConfig(c.root, 'alpha.json', {
      model_name: 'alpha-model',
      display_name: 'Alpha',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.models, 'alpha'),
    })
    writeConfig(c.root, 'beta.json', {
      model_name: 'beta-model',
      exe: 'component:strata-q4-lite',
      args: ['--native', join(c.models, 'beta', 'missing.gguf')],
    })
    writeConfig(c.root, 'outside.json', {
      model_name: 'outside',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.temp, 'outside-model'),
    })
    writeConfig(c.root, 'unsupported.json', {
      model_name: 'unsupported',
      exe: 'component:something-else',
      own_gguf_dir: join(c.models, 'alpha'),
    })

    const scan = scanModelConfigs(c.root, c.models)
    assert.equal(scan.matched.length, 2)
    const alpha = scan.matched.find((item) => item.modelName === 'alpha-model')
    const beta = scan.matched.find((item) => item.modelName === 'beta-model')
    assert.equal(alpha.available, true)
    assert.deepEqual(alpha.missing, [])
    assert.equal(beta.available, false)
    assert.equal(beta.missing.length, 1)
    assert.ok(beta.missing[0].endsWith('missing.gguf'))
    assert.equal(scan.unsupported.length, 1)
    assert.equal(scan.unsupported[0].modelName, 'unsupported')
  } finally {
    c.cleanup()
  }
})

test('registerCandidates registers only available models and keeps each profile params isolated', () => {
  const c = makeCase()
  try {
    mkdirSync(join(c.models, 'gamma'), { recursive: true })
    writeFileSync(join(c.models, 'gamma', 'model.gguf'), 'fake')
    writeConfig(c.root, 'alpha.json', {
      model_name: 'alpha-model',
      display_name: 'Alpha',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.models, 'alpha'),
    })
    writeConfig(c.root, 'beta.json', {
      model_name: 'beta-model',
      display_name: 'Beta',
      exe: 'component:strata-q4-lite',
      args: ['--native', join(c.models, 'beta', 'missing.gguf')],
    })
    writeConfig(c.root, 'gamma.json', {
      model_name: 'gamma-model',
      display_name: 'Gamma',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.models, 'gamma'),
    })
    const scan = scanModelConfigs(c.root, c.models)
    const first = registerCandidates(c.config, { modelDir: c.models, candidates: scan.matched })
    assert.equal(first.added, 1)
    assert.equal(first.updated, 1)
    const registry = loadRegistry(c.config)
    assert.equal(registry.profiles.length, 2)
    assert.equal(registry.activeId, 'alpha-model')

    updateProfileParams(c.config, 'alpha-model', { temperature: 0.15, engineKv: 'q4_0', ignoredKey: 1 })
    const after = loadRegistry(c.config)
    assert.equal(after.profiles[0].params.temperature, 0.15)
    assert.equal(after.profiles[0].params.engineKv, 'q4_0')
    assert.equal(after.profiles[0].params.ignoredKey, undefined)

    // 第二次扫描同一模型：不新增，已有参数不被覆盖。
    const second = registerCandidates(c.config, { modelDir: c.models, candidates: scan.matched })
    assert.equal(second.added, 0)
    assert.equal(second.updated, 2)
    const again = loadRegistry(c.config)
    const alpha = again.profiles.find((profile) => profile.id === 'alpha-model')
    assert.equal(alpha.params.temperature, 0.15)

    const merged = configForProfile(c.config, alpha)
    assert.equal(merged.temperature, 0.15)
    assert.equal(merged.engineKv, 'q4_0')
    assert.equal(merged.profileId, 'alpha-model')
    assert.ok(merged.configFile.endsWith('alpha.json'))

    assert.equal(findProfile(again, 'alpha-model').id, 'alpha-model')
    assert.equal(findProfile(again, 'alpha-model'), findProfile(again, 'alpha-model'))
  } finally {
    c.cleanup()
  }
})

test('setActiveProfile switches active model and rejects unknown ids', () => {
  const c = makeCase()
  try {
    writeConfig(c.root, 'alpha.json', {
      model_name: 'alpha-model',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.models, 'alpha'),
    })
    writeConfig(c.root, 'beta.json', {
      model_name: 'beta-model',
      exe: 'component:strata-q4-lite',
      own_gguf_dir: join(c.models, 'beta'),
    })
    const scan = scanModelConfigs(c.root, c.models)
    registerCandidates(c.config, { modelDir: c.models, candidates: scan.matched })
    setActiveProfile(c.config, 'beta-model')
    const registry = loadRegistry(c.config)
    assert.equal(registry.activeId, 'beta-model')
    assert.equal(registry.profiles.length, 2)
    assert.throws(() => setActiveProfile(c.config, 'not-a-model'), /没有找到模型档案/)
  } finally {
    c.cleanup()
  }
})

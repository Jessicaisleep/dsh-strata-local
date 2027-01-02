import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { scanEnvironment, verifyEd25519 } from '../lib/strataEnv.js'
import { mountRoutes } from '../lib/routes.js'
import { buildLlamaArgs, scanLlamaEnvironment } from '../lib/llamaServer.js'

async function writeFileAt(path, text = '') {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

test('verifyEd25519 verifies a valid signature and rejects tampering', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ format: 'der', type: 'spki' })
  const raw = der.subarray(der.length - 32).toString('base64')
  const payload = Buffer.from('strata feed bytes')
  const signature = sign(null, payload, privateKey).toString('base64')

  assert.equal(verifyEd25519(payload, signature, raw), true)
  assert.equal(verifyEd25519(Buffer.from('strata feed bytez'), signature, raw), false)
  assert.equal(verifyEd25519(payload, signature, 'not-a-key'), false)
})

test('scanEnvironment reports an empty directory as missing required files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'strata-env-empty-'))
  try {
    const scan = scanEnvironment(root)
    assert.equal(scan.exists, true)
    assert.equal(scan.ok, false)
    assert.equal(scan.missingCount, 7)
    assert.equal(scan.needsDownload, true)
    assert.equal(scan.controlDirExists, false)
    assert.deepEqual(
      scan.missingEngineComponents.map((item) => item.id),
      ['strata-q4-lite'],
    )
    assert.equal(scan.configCount, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scanEnvironment accepts a complete synthetic q4_lite installation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'strata-env-ok-'))
  try {
    const control = join(root, '_control0187')
    await writeFileAt(join(control, 'strata.py'), '# control')
    await writeFileAt(join(control, 'bin', 'strata.cmd'), '@echo off')
    await writeFileAt(join(control, 'python', 'python.exe'), 'stub')
    await writeFileAt(join(control, 'serve', 'server.py'), '# server')
    await writeFileAt(join(control, 'VERSION'), '0.1.87\n')
    const engine = join(
      root,
      'components',
      'shapes',
      'q4_lite',
      'engine',
      '0.1.84-windows-x86_64-cuda-cuda13',
    )
    await writeFileAt(join(engine, 'strata.exe'), 'stub')
    await writeFileAt(
      join(engine, 'engine-component.json'),
      JSON.stringify({
        id: 'strata-q4-lite',
        version: '0.1.84',
        platform: 'windows-x86_64',
        backend: 'cuda',
        variant: 'cuda13',
        entrypoint: 'strata.exe',
      }),
    )
    await writeFileAt(join(root, 'configs', 'qwen4.json'), JSON.stringify({ exe: 'component:strata-q4-lite' }))

    const scan = scanEnvironment(root)
    assert.equal(scan.ok, true)
    assert.equal(scan.missingCount, 0)
    assert.equal(scan.needsDownload, false)
    assert.equal(scan.configCount, 1)
    assert.equal(scan.items.find((item) => item.key === 'engine:strata-q4-lite').ok, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mountRoutes exposes env routes with method and same-origin guards', async () => {
  const root = await mkdtemp(join(tmpdir(), 'strata-env-route-'))
  try {
    const routes = new Map()
    const webServer = {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }
    const runtime = {
      getConfig: () => ({
        strataRoot: root,
        baseUrl: 'http://127.0.0.1:8086',
        llamaEnabled: true,
      }),
      engine: { status: () => ({ phase: 'idle' }) },
      llama: {
        status: () => ({ phase: 'idle', alive: false }),
        startInBackground: () => {},
        start: async () => ({ ok: true, pid: 1, models: ['stub'] }),
        stop: async () => ({ ok: true }),
      },
      health: async () => ({ running: false }),
      install: () => ({ ok: true }),
    }
    const dispose = mountRoutes(webServer, runtime)
    try {
      for (const path of [
        '/strata-local/env/info',
        '/strata-local/env/scan',
        '/strata-local/env/options',
        '/strata-local/env/download',
        '/strata-local/env/download/status',
        '/strata-local/models',
        '/strata-local/models/scan',
        '/strata-local/models/active',
        '/strata-local/models/params',
        '/strata-local/llama/info',
        '/strata-local/llama/scan',
        '/strata-local/llama/status',
        '/strata-local/llama/start',
        '/strata-local/llama/stop',
        '/strata-local/manager/list',
        '/strata-local/manager/act',
        '/strata-local/manager/inventory',
        '/strata-local/manager/settings',
        '/strata-local/manager/benchmark',
      ]) {
        assert.equal(typeof routes.get(path), 'function', `missing route ${path}`)
      }
      assert.equal(routes.size, 22)

      const call = async (path, method, body, headers = {}) => {
        const request = {
          method,
          url: path,
          headers: { host: '127.0.0.1:64366', 'sec-fetch-site': 'same-origin', ...headers },
          async *[Symbol.asyncIterator]() {
            if (body !== undefined) yield Buffer.from(JSON.stringify(body))
          },
        }
        const result = { status: 0, headers: null, body: '' }
        const response = {
          writeHead(status, responseHeaders) {
            result.status = status
            result.headers = responseHeaders
          },
          end(data) {
            result.body = String(data ?? '')
          },
        }
        await routes.get(path.split('?')[0])(request, response)
        return { ...result, json: result.body === '' ? null : JSON.parse(result.body) }
      }

      const info = await call('/strata-local/env/info', 'GET')
      assert.equal(info.status, 200)
      assert.equal(info.json.defaultRoot, root)

      const scan = await call('/strata-local/env/scan', 'POST', { root })
      assert.equal(scan.status, 200)
      assert.equal(scan.json.missingCount, 7)

      const rejected = await call('/strata-local/env/scan', 'POST', { root }, { 'sec-fetch-site': 'cross-site' })
      assert.equal(rejected.status, 403)

      const wrongMethod = await call('/strata-local/env/scan', 'GET')
      assert.equal(wrongMethod.status, 405)

      const status = await call('/strata-local/env/download/status', 'GET')
      assert.equal(status.status, 200)
      assert.equal(status.json.job, null)

      const llamaInfo = await call('/strata-local/llama/info', 'GET')
      assert.equal(llamaInfo.status, 200)
      assert.equal(llamaInfo.json.enabled, true)
      assert.equal(llamaInfo.json.baseUrl, 'http://127.0.0.1:9931')

      // 开启 llama 模型不得改变 STRATA 引擎的状态/启停路由。
      const engineStatus = await call('/strata-local/status', 'GET')
      assert.equal(engineStatus.status, 200)
      assert.equal(engineStatus.json.backend, 'strata')

      const llamaStart = await call('/strata-local/llama/start', 'POST', {})
      assert.equal(llamaStart.status, 409)

      const llamaStatus = await call('/strata-local/llama/status', 'GET')
      assert.equal(llamaStatus.status, 200)
      assert.equal(llamaStatus.json.scan.ok, false)
    } finally {
      dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('llama-server environment scan and args builder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'strata-llama-'))
  try {
    const server = join(root, 'llama-server.exe')
    const model = join(root, 'model.gguf')
    const draft = join(root, 'draft.gguf')
    await writeFile(server, 'stub')
    await writeFile(model, 'stub')
    await writeFile(draft, 'stub')

    const okScan = scanLlamaEnvironment({
      llamaServerPath: server,
      llamaModelPath: model,
      llamaDraftPath: draft,
    })
    assert.equal(okScan.ok, true)
    assert.equal(okScan.missingCount, 0)
    assert.equal(okScan.requiredCount, 2)
    assert.equal(okScan.draftOk, true)

    const args = buildLlamaArgs({
      llamaServerPath: server,
      llamaModelPath: model,
      llamaDraftPath: draft,
      llamaDraftType: 'draft-mtp',
      llamaDraftMax: 4,
      llamaPort: 9931,
      llamaContextSize: 8192,
      llamaAlias: 'gemma4',
      llamaExtraArgs: '--jinja -fa on',
    })
    assert.deepEqual(args.slice(0, 2), ['-m', model])
    assert.equal(args.includes('--host'), true)
    assert.equal(args.includes('127.0.0.1'), true)
    assert.equal(args.includes('--port'), true)
    assert.equal(args.includes('9931'), true)
    assert.equal(args.includes('--alias'), true)
    assert.equal(args.includes('gemma4'), true)
    assert.equal(args.includes('-md'), true)
    assert.equal(args.includes(draft), true)
    assert.equal(args.includes('--spec-type'), true)
    assert.equal(args.includes('draft-mtp'), true)
    assert.equal(args.includes('--spec-draft-n-max'), true)
    assert.equal(args.includes('4'), true)

    const noDraftArgs = buildLlamaArgs({
      llamaModelPath: model,
      llamaDraftPath: draft,
      llamaDraftType: 'none',
    })
    assert.equal(noDraftArgs.includes('-md'), false)
    assert.equal(noDraftArgs.includes('--spec-type'), false)

    const missing = scanLlamaEnvironment({
      llamaServerPath: '',
      llamaModelPath: '',
      llamaDraftPath: join(root, 'missing.gguf'),
    })
    assert.equal(missing.ok, false)
    assert.equal(missing.missingCount, 2)
    assert.equal(missing.optionalMissing.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

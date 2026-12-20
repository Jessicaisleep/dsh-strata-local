import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { scanEnvironment, verifyEd25519 } from '../lib/strataEnv.js'
import { mountRoutes } from '../lib/routes.js'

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
    const control = join(root, '_control0177')
    await writeFileAt(join(control, 'strata.py'), '# control')
    await writeFileAt(join(control, 'bin', 'strata.cmd'), '@echo off')
    await writeFileAt(join(control, 'python', 'python.exe'), 'stub')
    await writeFileAt(join(control, 'serve', 'server.py'), '# server')
    await writeFileAt(join(control, 'VERSION'), '0.1.85\n')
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
      getConfig: () => ({ strataRoot: root, baseUrl: 'http://127.0.0.1:8086' }),
      engine: { status: () => ({ phase: 'idle' }) },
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
      ]) {
        assert.equal(typeof routes.get(path), 'function', `missing route ${path}`)
      }
      assert.equal(routes.size, 12)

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
    } finally {
      dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

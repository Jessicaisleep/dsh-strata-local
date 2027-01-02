import test from 'node:test'
import assert from 'node:assert/strict'
import { inventoryV2 } from '../lib/inventoryV2.js'

const runtime = { getConfig: () => ({ port: 43210, modelDir: 'fallback' }) }

test('inventory refreshes metadata by exact catalog id; usage total avoids double counting shared files', async t => {
  const state = {
    catalog: { families: [{ title: 'Nova-32B', sizes: [{ id: 'next', model: 'ALT' }, { id: 'custom', model: 'Q5' }] }] },
    installed: { models: [{ model: 'custom', context: 131072, diskBytes: 17143326240 }], usage: { total_bytes: 91996267386 } },
    hardware: { gpus: [{ usable: false, name: 'unused' }, { name: 'gpu', vram_gb: 12 }], ram_gb: 31.7, ram_available_gb: 0 },
    downloadDirectory: 'local', downloadFreeBytes: 585420410880,
  }
  const stub = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:43210/api/native')
    assert.equal(options.redirect, 'error')
    return Response.json(state)
  })
  const first = await inventoryV2(runtime)
  assert.deepEqual(first.models, [{ id: 'custom', title: 'Nova 32B', context: '128K', disk: '17 GB', quant: 'Q5', brand: '' }])
  assert.deepEqual(first.hardware, { gpu: 'gpu', vram: '12 GB', ram: '31.7 GB', freeRam: '0 GB' })
  assert.deepEqual(first.storage, { path: 'local', used: '92 GB', free: '585 GB' })
  state.installed.models = [{ model: 'unknown', display_name: 'Local', context: 1048576 }]
  assert.deepEqual((await inventoryV2(runtime)).models, [{ id: 'unknown', title: 'Local', context: '1M', disk: '', quant: '', brand: '' }])
  state.installed.models = []
  assert.deepEqual((await inventoryV2(runtime)).models, [])
  assert.equal(stub.mock.callCount(), 3)
})

test('inventory returns empty strings without a desktop or on invalid ports', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline') })
  assert.deepEqual(await inventoryV2(runtime), { models: [], hardware: { gpu: '', vram: '', ram: '', freeRam: '' }, storage: { path: 'fallback', used: '', free: '' } })
  await inventoryV2({ getConfig: () => ({ port: '123/other' }) })
  assert.equal(stub.mock.callCount(), 1)
})

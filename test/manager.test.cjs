'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { createManager } = require('../lib/manager.cjs');
const row = model => ({ model, ready: true, readiness: { action: 'load', revision: `revision-${model}` } });
const instance = { model: 'a', status: 'ready', id: 'abc-123', loadedAt: 'time' };
function desktop() {
  const state = { available: true, installed: { models: [row('a')] }, instances: [], jobs: [] };
  const calls = [];
  const mgr = createManager('', { fetch: async (url, init) => {
    if (!init.method) return Response.json(state);
    calls.push([url, JSON.parse(init.body)]);
    if (url.endsWith('/unload')) return Response.json({ instances: [] });
    return Response.json({ id: 'job1', state: 'running' });
  } });
  return { state, calls, mgr };
}
test('desktop: live additions/removals and stale snapshot protection', async () => {
  const { state, calls, mgr } = desktop();
  const first = await mgr.list();
  state.installed.models.push(row('new-model'));
  await assert.rejects(mgr.act({ action: 'load', expected: first.revision, id: 'a' }), /刷新/);
  assert.equal(calls.length, 0);
  state.installed.models.shift();
  const next = await mgr.list();
  assert.deepEqual(next.models.map(m => m.id), ['new-model']);
  await mgr.act({ action: 'load', expected: next.revision, id: 'new-model' });
  assert.deepEqual(calls[0][1].args.confirmedUnloads, []);
  state.jobs.push({ id: 'job1', state: 'error', error: 'not enough VRAM' });
  assert.match((await mgr.list()).message, /VRAM/);
});
test('desktop: atomic switch pins both revisions and unload addresses exact instance', async () => {
  const { state, calls, mgr } = desktop();
  state.instances.push(instance);
  state.installed.models.push(row('b'));
  const expected = (await mgr.list()).revision;
  await assert.rejects(mgr.act({ action: 'load', id: 'b', expected }));
  await mgr.act({ action: 'switch', id: 'b', expected });
  assert.deepEqual(calls[0][1], { kind: 'load', args: { model: 'b', localOnly: true, expectedRevision: 'revision-b', confirmedUnloads: [{ id: 'abc-123', model: 'a', loadedAt: 'time' }] } });
  state.instances = [{ ...instance, model: 'b', id: 'b-2' }];
  const latest = await mgr.list();
  assert.deepEqual(latest.models.map(m => m.running), [false, true]);
  await mgr.act({ action: 'unload', id: 'b', expected: latest.revision });
  assert.match(calls[1][0], /instances\/b-2\/unload$/);
});
test('invalid state never authorizes an operation', async () => {
  const bad = createManager('', { fetch: async () => Response.json({}) });
  await assert.rejects(bad.list(), /尚未就绪/);
  const { state, calls, mgr } = desktop();
  state.jobs.push({ state: 'running' });
  const current = await mgr.list();
  assert.ok(current.busy);
  await assert.rejects(mgr.act({ action: 'load', id: 'a', expected: current.revision }));
  assert.equal(calls.length, 0);
});
const offline = async () => { throw Object.assign(new Error('offline'), { cause: { code: 'ECONNREFUSED' } }); };
test('standalone: live inventory, load, switch, pinned stop and loss of ownership', async t => {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'dsh-manager-test-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const models = [];
  async function add(id) {
    const raw = JSON.stringify({ model_name: id, port: 8080, args: ['--ctx', '65536'] });
    const source_config = path.join(folder, `${id}.json`);
    await fs.writeFile(source_config, raw);
    models.push({ id, source_config, component_status: 'present', source_sha256: createHash('sha256').update(raw).digest('hex') });
  }
  let state = { state: 'stopped', ok: true }, count = 0;
  const stops = [];
  const control = {
    installedModels: async () => ({ models }), status: async () => state,
    requireFreeSlot: async () => assert.equal(state.state, 'stopped'),
    saveProfile: async (_, config) => {
      const cfg = JSON.parse(await fs.readFile(config, 'utf8'));
      assert.equal(cfg.port, 47831);
      assert.deepEqual(cfg.args, ['--ctx', '65536']);
    },
    start: async () => (state = { ok: true, state: 'ready', instance_id: `i${++count}` }),
    stop: async (_, { expectedInstanceId }) => { stops.push(expectedInstanceId); state = { ok: true, state: 'stopped' }; }
  };
  const mgr = createManager('', { folder, control, fetch: offline });
  const act = async (action, id) => {
    await mgr.act({ action, id, expected: (await mgr.list()).revision });
    for (let attempt = 0; attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      const out = await mgr.list();
      if (!out.busy) { assert.doesNotMatch(out.message, /失败/); return out; }
    }
    assert.fail('manager task did not complete');
  };
  assert.equal((await mgr.list()).models.length, 0);
  await add('alpha');
  assert.equal((await act('load', 'alpha')).models[0].running, true);
  await add('beta');
  assert.deepEqual((await act('switch', 'beta')).models.map(m => m.running), [false, true]);
  models.shift();
  assert.deepEqual((await mgr.list()).models.map(m => m.id), ['beta']);
  assert.equal((await act('unload', 'beta')).models[0].running, false);
  assert.deepEqual(stops, ['i1', 'i2']);
  state = { ok: true, state: 'ready', instance_id: 'foreign' };
  await assert.rejects(mgr.list(), /不能接管/);
});

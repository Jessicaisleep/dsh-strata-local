'use strict';
// Only the desktop API may manipulate its instances. In standalone mode the
// official CLI owns a separate profile, and stop always pins the instance ID.
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { homedir } = require('node:os');
const digest = data => createHash('sha256').update(data).digest('hex');
const brief = value => typeof value === 'string' ? value.slice(0, 300) : '';
const context = n => Number.isInteger(n) && n > 0 ? ` · 上下文 ${n.toLocaleString('en-US')}` : '';
const changed = '模型或运行实例已变化，请刷新后再操作。';

async function official(root) {
  const dir = path.join(root, 'host', 'server');
  const api = await import(pathToFileURL(path.join(dir, 'control-runtime.mjs')).href);
  const env = { ...process.env, STRATA_CONTROL_DIR: path.join(root, 'control'), STRATA_OFFLINE: '1', STRATA_NO_ACQUIRE: '1' };
  const control = api.findControl({ env, hostDir: path.dirname(dir) });
  if (!control) throw new Error('未找到 Strata Control，请检查安装路径。');
  return api.createControl({ control, env });
}

function createManager(root, options = {}) {
  const port = Number(options.port ?? 47831);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Strata 端口无效。');
  const url = `http://127.0.0.1:${port}`;
  const profile = `dsh-strata-v1-${port}`;
  const folder = options.folder || path.join(process.env.LOCALAPPDATA || homedir(), 'DSH-Strata', profile);
  const receiptPath = path.join(folder, 'instance.json');
  let cli, locking = false, task = '', result = '', lastJob = '';
  async function request(route, body) {
    const write = body !== undefined;
    let res;
    try {
      res = await (options.fetch || fetch)(url + route, {
        redirect: 'error', signal: AbortSignal.timeout(write ? 150000 : 12000),
        ...(write ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
      });
    } catch (e) {
      if (!write && e.cause?.code === 'ECONNREFUSED') return null;
      throw new Error('Strata 连接中断或超时，请核实运行状态后再操作。');
    }
    if (!write && [401, 403, 404, 405].includes(res.status)) return { occupied: true };
    if (write && res.status === 403) throw new Error('Strata 桌面端未授权外部控制。请完全退出 Strata（含托盘），刷新后使用 DSH 独立模式。');
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(brief(data?.error?.message || data?.error || data?.message) || `Strata HTTP ${res.status}`);
    if (!data) throw new Error('Strata 端口未返回有效数据，请核对端口。');
    return data;
  }
  function view(mode, models, instances, revisions, busy, message) {
    const revision = digest(JSON.stringify([mode, models, instances, revisions]));
    return { mode, instances, output: { mode, models, revision, busy: !!busy, message } };
  }
  function desktop(s) {
    if (!s.available || !Array.isArray(s.installed?.models) || !Array.isArray(s.instances) || !Array.isArray(s.jobs)) throw new Error('Strata 桌面端尚未就绪，请稍后刷新。');
    const instances = s.instances.filter(i => i.status !== 'error').map(({ id, model, loadedAt, status }) => ({ id, model, loadedAt, status }));
    const active = s.jobs.find(j => j.state === 'running');
    const job = s.jobs.find(j => j.id === lastJob);
    const external = Array.isArray(s.external) && s.external.some(e => !s.instances.some(i => i.port === e.port));
    const models = s.installed.models.map(m => {
      const running = instances.some(i => i.model === m.model && i.status === 'ready');
      const ready = m.ready && m.readiness?.action === 'load' && m.readiness.revision;
      return { id: m.model, name: m.display_name || m.model_name || m.model, detail: `Strata 桌面端${context(m.context)}`, running,
        ...(!running && !ready ? { disabled: brief(m.readiness?.reason) || '请在 Strata 中完成模型准备' } : {}) };
    });
    const blocked = instances.length > 1 || instances.some(i => !i.loadedAt || !/^[a-z0-9-]+$/.test(i.id) || !models.some(m => m.id === i.model));
    const busy = active || instances.some(i => i.status !== 'ready');
    let message = '桌面模式';
    if (job?.state === 'done' && models.some(m => m.id === job.model && m.running)) message = 'Strata 加载任务已完成';
    if (job?.state === 'error' || job?.state === 'cancelled') message = `加载未完成：${brief(job.error || job.summary)}`;
    if (busy) message = brief(active?.summary) || 'Strata 正在切换运行状态…';
    if (external || blocked) message = '存在外部或多个模型实例，请先在 Strata 中处理。';
    const revisions = s.installed.models.map(m => m.readiness?.revision);
    return { ...view('desktop', models, instances, revisions, busy, message), revisions, blocked: blocked || external };
  }
  async function snapshot() {
    const s = await request('/api/native');
    if (s && !s.occupied) return desktop(s);
    cli ??= options.control || await official(root);
    const [catalog, status, owner] = await Promise.all([cli.installedModels(), cli.status(profile),
      fs.readFile(receiptPath, 'utf8').then(JSON.parse).catch(() => null)]);
    const stopped = status.ok && ['stale', 'stopped'].includes(status.state);
    const mine = status.ok && status.state === 'ready' && status.instance_id && status.instance_id === owner?.instance && owner?.model;
    if (!mine && !task && (s || !stopped)) throw new Error(`端口 ${port} 或控制档案已被占用，不能接管。请先检查 Strata 状态。`);
    const rows = catalog.models.filter(m => m.source_config && m.id);
    const models = rows.map(m => ({ id: m.id, name: m.name || m.id, running: mine === m.id,
      detail: `DSH 独立模式${context(m.context_tokens)}`,
      ...(mine !== m.id && (m.component_status !== 'present' || !m.source_sha256 || (m.readiness?.action && m.readiness.action !== 'load')) ? { disabled: '需在 Strata 中完成模型或引擎准备' } : {}) }));
    if (mine && !rows.some(m => m.id === mine)) models.push({ id: mine, name: mine, detail: '运行中 · 本地配置已移除', running: true });
    const instances = mine ? [{ id: status.instance_id, model: mine }] : [];
    return { ...view('standalone', models, instances, rows.map(m => m.source_sha256), !!task, task || result || 'DSH 独立模式 · 使用本机已保存的模型配置'), rows };
  }
  async function list() {
    const snap = await snapshot();
    if (snap.blocked) for (const model of snap.output.models) model.disabled = snap.output.message;
    return snap.output;
  }
  async function run(action, row, instance) {
    let temp;
    try {
      let configPath;
      if (action !== 'unload') {
        const raw = await fs.readFile(row.source_config);
        if (digest(raw) !== row.source_sha256) throw new Error(changed);
        const config = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
        if (config.api_key || (config.host && config.host !== '127.0.0.1')) throw new Error('该模型有专用鉴权或监听配置，请用 Strata 加载。');
        await fs.mkdir(folder, { recursive: true });
        temp = await fs.mkdtemp(path.join(folder, 'load-'));
        configPath = path.join(temp, 'model.json');
        await fs.writeFile(configPath, JSON.stringify({ ...config, port }), { mode: 0o600 });
      }
      if (instance) {
        task = '正在等待当前请求结束并卸载模型…';
        await cli.stop(profile, { expectedInstanceId: instance.id });
      }
      await cli.requireFreeSlot(profile);
      if (action === 'unload') return '';
      task = `正在加载 ${row.id}…`;
      const saved = path.join(folder, 'model.json');
      await fs.rename(configPath, saved);
      await cli.saveProfile(profile, saved);
      const started = await cli.start(profile, { dieWithPid: process.pid });
      if (!started.instance_id) throw new Error('未取得 Strata 实例标识，请核实启动状态。');
      const receipt = { instance: started.instance_id, model: row.id };
      await fs.writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
      return '';
    } finally {
      if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }
  async function act({ action, id, expected }) {
    if (locking || task) throw new Error('已有操作正在执行，请稍候。');
    locking = true;
    try {
      const snap = await snapshot();
      const { output, instances } = snap;
      if (snap.blocked || output.busy) throw new Error(output.message);
      const index = output.models.findIndex(m => m.id === id);
      const model = output.models[index];
      if (!model || expected !== output.revision || action !== (model.running ? 'unload' : instances.length ? 'switch' : 'load')) throw new Error(changed);
      if (model.disabled) throw new Error(model.disabled);
      if (snap.mode === 'desktop') {
        if (action === 'unload') {
          const state = await request(`/api/native/instances/${instances[0].id}/unload`, {});
          if (!Array.isArray(state.instances) || state.instances.some(i => i.id === instances[0].id)) throw new Error('未确认实例已卸载，请刷新。');
          lastJob = '';
          return { message: '模型已卸载' };
        }
        const job = await request('/api/native/operations', { kind: 'load', args: { model: id, localOnly: true,
          expectedRevision: snap.revisions[index], confirmedUnloads: instances.map(({ id, model, loadedAt }) => ({ id, model, loadedAt })) } });
        if (!job.id || job.state === 'error') throw new Error(brief(job.error) || 'Strata 未接受加载任务。');
        lastJob = job.id;
        return { message: '已提交给 Strata，等待模型就绪。' };
      }
      task = '正在检查本地配置…';
      run(action, snap.rows[index], instances[0]).then(message => { result = message; }, error => {
        result = `操作失败：${brief(error.message) || '请检查 Strata 运行状态'}`;
      }).finally(() => { task = ''; });
      return { message: '已提交，正在处理…' };
    } finally { locking = false; }
  }
  return { list, act };
}
module.exports = { createManager };

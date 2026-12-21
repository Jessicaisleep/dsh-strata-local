/**
 * 浏览器端设置页。
 *
 * 落点：`settings.section`（整页）。理由与本机已验证的同款插件一致 ——
 * 0.2.2-rc.5 起官方客户端不再声明 `settings.plugin.item`，第三方注册到那里的
 * 行不会渲染；`settings.general.item` 只够塞一行，而这里要放几十个字段。
 *
 * 写入：`ctx.configForms.get('strata-local')` → 控制器只有
 * `getSnapshot()` / `subscribe()` / `set(field, next)` 三件套（没有 React
 * 绑定，也没有 `write()`）。只有宿主 Config 里标了 `.volatile()` 的字段写得
 * 进去，改完不重启插件（宿主发 `loader/volatile-update`，主进程重建快照）。
 *
 * 页面额外提供两处宿主设置页做不到的东西（都走本插件注册的同源 HTTP 路由）：
 *   - 引擎启停按钮；
 *   - 实时状态（端点是否响应、托管 pid、启动阶段、最近日志）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-strata-local',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** profile entry id，也是 settings 命名空间。 */
    const NAMESPACE = 'strata-local'
    const STYLE_ID = 'dsh-strata-local-settings'

    /*
     * 样式注意事项（踩过，别再改回去）：
     *
     * 1. **主按钮的 hover 必须单独写一条，且选择器权重不低于通用 hover。**
     *    原来只有 `.sl-btn:hover:not(:disabled){background:bg-layer-3}` 和
     *    `.sl-btn-primary{background:brand-primary}`，前者权重更高，于是鼠标
     *    一移上去蓝底就被换成 layer-3 —— 在浅色主题里就是「整个变成白色」。
     * 2. 主按钮底色用 `--dsw-alias-button-primary-fill` / `...-hover`，这两个
     *    是宿主给按钮准备的语义别名，随主题联动；`--dsw-alias-brand-primary`
     *    是品牌色，不保证与按钮前景色有足够对比。
     * 3. **主按钮的文字色只能用 `--dsw-alias-label-primary-foreground`。**
     *    别用 `--dsw-alias-label-primary-inverted` —— 那个 token 在两套主题下
     *    都是 bluish-800 rgb(53,54,56) 深灰，而 fill 在浅色下是 bluish-1000
     *    rgb(15,17,21) 近黑：文字与底色几乎同色，按钮就成了一块没字的黑块。
     *    宿主官方 `Button.module.css` 的 `.primary` 用的就是 `-foreground`。
     * 4. 权重账（务必对齐，否则又变白）：
     *    - 通用 hover `.sl-btn:hover:not(:disabled)`      = (0,3,0)
     *    - 主按钮静态 `.sl-btn.sl-btn-primary`            = (0,2,0)
     *    - 主按钮 hover `.sl-btn.sl-btn-primary:hover:not(:disabled)` = (0,4,0)
     *    主按钮 hover 必须**比通用 hover 更高**才压得住；光靠 `.sl-btn-primary`
     *    这一层类名（(0,1,0)）是压不住 (0,3,0) 的。另外这条 hover 规则必须写在
     *    通用 hover **之后**，同权重时后者胜。
     * 5. `:where()` 权重为 0，用它包住布局类选择器，避免再压过语义类。
     */
    const CSS = `
.sl-page{display:flex;flex-direction:column;gap:18px;padding:4px 0 24px}
.sl-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:8px}
.sl-head{display:flex;align-items:center;gap:10px;cursor:pointer;user-select:none}
.sl-title{font-size:14px;font-weight:600;line-height:22px;display:flex;align-items:center;gap:8px;flex:1}
.sl-caret{color:var(--dsw-alias-label-tertiary);font-size:11px;transition:transform .15s;flex:none}
.sl-caret-open{transform:rotate(90deg)}
.sl-count{font-size:11px;color:var(--dsw-alias-label-tertiary);font-weight:400}
.sl-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.sl-body{display:flex;flex-direction:column;gap:0;margin-top:4px}
.sl-row{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding:10px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.sl-row:last-child{border-bottom:none}
.sl-text{min-width:0;flex:1}
.sl-label{font-size:13px;line-height:20px}
.sl-hint{color:var(--dsw-alias-label-secondary);margin-top:3px;font-size:12px;line-height:17px}
.sl-control{flex:none;display:flex;align-items:center;gap:8px;padding-top:2px}
.sl-input{width:104px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;box-sizing:border-box}
.sl-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.sl-input:disabled{opacity:.55}
.sl-input-wide{width:300px}
.sl-input-full{width:340px}
.sl-check{width:16px;height:16px;margin:0;cursor:pointer;accent-color:var(--dsw-alias-brand-primary)}
.sl-check:disabled{cursor:default;opacity:.55}
.sl-select{padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;box-sizing:border-box;min-width:132px;cursor:pointer}
.sl-select:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.sl-select:disabled{cursor:default;opacity:.55}
.sl-btn{padding:6px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;cursor:pointer;line-height:18px}
.sl-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.sl-btn:disabled{opacity:.45;cursor:default}
.sl-btn.sl-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
.sl-btn.sl-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-foreground)}
.sl-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2)}
.sl-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.sl-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}
.sl-dot-on{background:var(--dsw-alias-state-success-primary)}
.sl-dot-off{background:var(--dsw-alias-state-error-primary)}
.sl-dot-wait{background:var(--dsw-alias-state-warn-primary)}
.sl-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:17px}
.sl-log{max-height:180px;overflow:auto;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-secondary)}
.sl-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.sl-ok{color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px;word-break:break-all}
.sl-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;word-break:break-all}
.sl-warn{color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px}
.sl-banner{padding:10px 14px;border-radius:10px;font-size:12px;line-height:18px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.sl-banner-error{border-color:var(--dsw-alias-state-error-secondary);color:var(--dsw-alias-state-error-primary)}
.sl-env-path{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sl-env-input{flex:1;min-width:280px;width:auto}
.sl-env-section{display:flex;flex-direction:column;gap:8px;padding-top:2px}
.sl-subtitle{font-size:13px;font-weight:600;line-height:20px;display:flex;align-items:center;gap:8px}
.sl-env-list{display:flex;flex-direction:column;gap:0;margin-top:4px}
.sl-env-item{display:flex;align-items:flex-start;gap:10px;padding:9px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.sl-env-item:last-child{border-bottom:none}
.sl-env-item-body{flex:1;min-width:0}
.sl-env-item .sl-mono{word-break:break-all}
.sl-env-download-row{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.sl-env-download-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:10px}
.sl-env-job{display:flex;flex-direction:column;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2)}
.sl-env-select{min-width:250px;max-width:100%}
.sl-progress{height:8px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);overflow:hidden}
.sl-progress-bar{height:100%;border-radius:999px;background:var(--dsw-alias-button-primary-fill);transition:width .25s}
`

    if (
      typeof document !== 'undefined' &&
      document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) === null
    ) {
      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-strata-local'
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    /** 同源 HTTP 路由（主进程注册的），设置页用它做启停与状态刷新。 */
    async function api(path, options, timeoutMs = 15000) {
      // 没有超时的 fetch 会让按钮看起来「完全没反应」：后端若同步等待端口就绪，
      // 请求会挂几十秒。这里硬性兜底，超时就当失败报出来。
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(`/strata-local${path}`, {
          credentials: 'same-origin',
          signal: controller.signal,
          ...options,
          headers: { 'content-type': 'application/json', ...(options?.headers ?? {}) },
        })
      } catch (error) {
        clearTimeout(timer)
        const aborted = error?.name === 'AbortError'
        return {
          ok: false,
          status: 0,
          body: { error: aborted ? `请求超时（${timeoutMs}ms）` : `请求失败：${error?.message ?? error}` },
        }
      }
      const text = await response.text()
      clearTimeout(timer)
      let body
      try {
        body = JSON.parse(text)
      } catch {
        body = { error: text.slice(0, 400) }
      }
      return { ok: response.ok, status: response.status, body }
    }

    /** 订阅 ConfigFormController 的快照（它没有 React 绑定）。 */
    function useFormSnapshot(form) {
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
      React.useEffect(() => {
        setSnapshot(form.getSnapshot())
        const off = form.subscribe(() => setSnapshot(form.getSnapshot()))
        return typeof off === 'function' ? off : undefined
      }, [form])
      return snapshot
    }

    /** 数字输入：编辑期间保留原样字符串，失焦/回车才落到配置里。 */
    function NumberField({ value, min, max, step, disabled, onCommit }) {
      const [draft, setDraft] = React.useState(String(value))
      React.useEffect(() => {
        setDraft(String(value))
      }, [value])

      const commit = () => {
        const parsed = Number(draft)
        if (!Number.isFinite(parsed) || draft.trim() === '') {
          setDraft(String(value))
          return
        }
        const floor = min === undefined ? -Infinity : min
        const ceil = max === undefined ? Infinity : max
        const clamped = Math.max(floor, Math.min(ceil, parsed))
        setDraft(String(clamped))
        if (clamped !== value) onCommit(clamped)
      }

      return h('input', {
        className: 'sl-input',
        type: 'number',
        step: step ?? 1,
        min,
        max,
        value: draft,
        disabled,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => {
          if (event.key === 'Enter') commit()
        },
      })
    }

    function TextField({ value, disabled, width, onCommit }) {
      const [draft, setDraft] = React.useState(value)
      React.useEffect(() => {
        setDraft(value)
      }, [value])
      const commit = () => {
        if (draft !== value) onCommit(draft)
      }
      const cls = width === 'full' ? 'sl-input sl-input-full' : width === 'wide' ? 'sl-input sl-input-wide' : 'sl-input'
      return h('input', {
        className: cls,
        type: 'text',
        value: draft,
        disabled,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => {
          if (event.key === 'Enter') commit()
        },
      })
    }

    function Row({ label, hint, control }) {
      return h(
        'div',
        { className: 'sl-row' },
        h(
          'div',
          { className: 'sl-text' },
          h('div', { className: 'sl-label' }, label),
          hint === undefined ? null : h('div', { className: 'sl-hint' }, hint),
        ),
        h('div', { className: 'sl-control' }, control),
      )
    }

    function Checkbox({ checked, disabled, label, onToggle }) {
      return h('input', {
        className: 'sl-check',
        type: 'checkbox',
        checked,
        disabled,
        'aria-label': label,
        onChange: (event) => onToggle(event.target.checked),
      })
    }

    /**
     * 枚举下拉。选项值都存成字符串，空串统一表示「不动」（保持原配置）。
     * 用原生 <select>：引擎参数里没有需要搜索的长列表，原生控件换来的是
     * 键盘可达、系统主题一致，不用自己维护弹出层。
     */
    function Select({ value, options, disabled, label, onChange }) {
      return h(
        'select',
        {
          className: 'sl-select',
          value,
          disabled,
          'aria-label': label,
          onChange: (event) => onChange(event.target.value),
        },
        options.map((option) =>
          h('option', { key: option.value, value: option.value }, option.label),
        ),
      )
    }

    /** 可折叠分组：字段一多，页面必须能收起来，否则永远在滚动。 */
    function Section({ title, desc, count, defaultOpen, children, right }) {
      const [open, setOpen] = React.useState(defaultOpen !== false)
      return h(
        'div',
        { className: 'sl-card' },
        h(
          'div',
          { className: 'sl-head', onClick: () => setOpen((v) => !v) },
          h('span', { className: `sl-caret${open ? ' sl-caret-open' : ''}` }, '\u25B6'),
          h(
            'div',
            { className: 'sl-title' },
            title,
            typeof count === 'number' ? h('span', { className: 'sl-count' }, `${count} 项`) : null,
          ),
          right === undefined
            ? null
            : h(
                'div',
                {
                  onClick: (event) => event.stopPropagation(),
                  style: { display: 'flex', gap: 8 },
                },
                right,
              ),
        ),
        desc === undefined ? null : h('div', { className: 'sl-desc' }, desc),
        open ? h('div', { className: 'sl-body' }, children) : null,
      )
    }

    function StatusCard() {
      const [state, setState] = React.useState({ loading: true })
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [note, setNote] = React.useState('')

      const refresh = React.useCallback(async () => {
        const result = await api('/status', { method: 'GET' }, 8000)
        if (result.ok) {
          setState({ loading: false, ...result.body })
          setError('')
        } else {
          setError(result.body?.error ?? `HTTP ${result.status}`)
          setState((prev) => ({ ...prev, loading: false }))
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        // 预热期间加快轮询，让「正在启动」的进度看得见。
        const phase = state.managed?.phase
        const interval = phase === 'starting' ? 1500 : 5000
        const timer = setInterval(() => void refresh(), interval)
        return () => clearInterval(timer)
      }, [refresh, state.managed?.phase])

      const act = async (path) => {
        setBusy(true)
        setError('')
        setNote('')
        try {
          const result = await api(path, { method: 'POST', body: '{}' })
          if (!result.ok) {
            setError(result.body?.error ?? `HTTP ${result.status}`)
          } else if (typeof result.body?.message === 'string') {
            setNote(result.body.message)
          }
          await refresh()
        } finally {
          setBusy(false)
        }
      }

      const running = state.endpoint?.running === true
      const phase = state.managed?.phase ?? 'idle'
      const managedAlive = state.managed?.alive === true
      const starting = phase === 'starting' && !running
      const failed = phase === 'failed'
      // 外部实例（不是本插件起的）在跑时，启动按钮不该灰掉 —— 灰掉的按钮
      // 用户点了不会有任何反应，看起来就是「按钮坏了」。改成可点，点了
      // 由后端回 409 + 明确原因，至少用户知道发生了什么。
      const externalOnly = running && !managedAlive

      const dot = state.loading
        ? 'sl-dot-wait'
        : running
          ? 'sl-dot-on'
          : starting
            ? 'sl-dot-wait'
            : 'sl-dot-off'

      // 阶段文案与按钮可用性：starting 期间禁用启动按钮，避免连点堆进程。
      const phaseText = {
        idle: '未托管进程',
        starting: '正在启动（预热权重中，首次可能要一两分钟）',
        ready: '已就绪',
        failed: '启动失败',
      }[phase] ?? phase

      const startLabel = starting
        ? '正在启动…'
        : externalOnly
          ? '已在运行（外部实例）'
          : running
            ? '已在运行'
            : '启动 STRATA 引擎'
      const canStart = !busy && !starting && !managedAlive
      const canStop = !busy && (managedAlive || starting)

      return h(
        'div',
        { className: 'sl-card' },
        h(
          'div',
          { className: 'sl-title' },
          h('span', { className: `sl-dot ${dot}` }),
          'STRATA 引擎状态',
          h(
            'button',
            {
              className: 'sl-btn',
              type: 'button',
              onClick: () => void refresh(),
              disabled: busy,
              style: { marginLeft: 'auto' },
            },
            '刷新',
          ),
        ),
        h(
          'div',
          { className: 'sl-desc' },
          running
            ? `端点 ${state.endpoint?.baseUrl ?? ''} 已响应（${state.endpoint?.latencyMs ?? '?'}ms）。模型：${(state.endpoint?.models ?? []).join(', ') || '—'}`
            : `端点 ${state.endpoint?.baseUrl ?? ''} 无响应。${starting ? '进程已拉起，正在等端口。' : ''}`,
        ),
        h(
          'div',
          { className: 'sl-mono' },
          `阶段：${phaseText}`,
          managedAlive ? `　pid ${state.managed?.pid}` : '',
          managedAlive ? `　已运行 ${Math.round((state.managed?.uptimeMs ?? 0) / 1000)}s` : '',
        ),
        managedAlive || starting
          ? null
          : h('div', { className: 'sl-note' }, '当前引擎不是本插件启动的（外部实例或未启动）。'),
        h(
          'div',
          { className: 'sl-control' },
          h(
            'button',
            {
              className: 'sl-btn sl-btn-primary',
              type: 'button',
              disabled: !canStart,
              onClick: () => void act('/start'),
            },
            startLabel,
          ),
          h(
            'button',
            {
              className: 'sl-btn sl-btn-danger',
              type: 'button',
              disabled: !canStop,
              onClick: () => void act('/stop'),
            },
            '停止 STRATA 引擎',
          ),
        ),
        note === '' ? null : h('div', { className: 'sl-ok' }, note),
        error === '' ? null : h('div', { className: 'sl-error' }, error),
        failed && state.managed?.lastError
          ? h('div', { className: 'sl-error' }, `上次启动失败：${state.managed.lastError}`)
          : null,
        state.installation?.ok === false
          ? h(
              'div',
              { className: 'sl-error' },
              `安装根不完整：${state.installation?.root}（python ${state.installation?.pythonOk ? 'ok' : '缺失'} / server.py ${state.installation?.serverOk ? 'ok' : '缺失'}）`,
            )
          : null,
        (state.managed?.tail ?? []).length === 0
          ? null
          : h('div', { className: 'sl-log sl-mono' }, (state.managed?.tail ?? []).slice(-24).join('\n')),
      )
    }

    /**
     * 可选 llama-server 接入面板：字段配置 + 独立环境检测 + 服务启停。
     * 与 EnvCheckPanel 一样，检测只读磁盘，不会加载模型。
     */
    function LlamaPanel({ form }) {
      const snapshot = useFormSnapshot(form)
      const value = snapshot.value ?? {}
      const locked = snapshot.status !== 'ready' || snapshot.writable === false
      const [state, setState] = React.useState({ loading: true })
      const [busy, setBusy] = React.useState(false)
      const [scanning, setScanning] = React.useState(false)
      const [error, setError] = React.useState('')
      const [note, setNote] = React.useState('')

      const write = (field, next) => {
        void form.set(field, next)
      }

      const refresh = React.useCallback(async () => {
        const result = await api('/llama/status', { method: 'GET' }, 8000)
        if (result.ok) {
          setState({ loading: false, ...result.body })
          setError('')
        } else {
          setError(result.body?.error ?? `HTTP ${result.status}`)
          setState((prev) => ({ ...prev, loading: false }))
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        const phase = state.managed?.phase
        const interval = phase === 'starting' ? 1500 : 5000
        const timer = setInterval(() => void refresh(), interval)
        return () => clearInterval(timer)
      }, [refresh, state.managed?.phase])

      const scanNow = async () => {
        setScanning(true)
        setError('')
        setNote('')
        try {
          const result = await api('/llama/scan', {
            method: 'POST',
            body: JSON.stringify({
              serverPath: value.llamaServerPath ?? '',
              modelPath: value.llamaModelPath ?? '',
              draftPath: value.llamaDraftPath ?? '',
              draftType: value.llamaDraftType ?? '',
              port: value.llamaPort ?? 9931,
              alias: value.llamaAlias ?? '',
            }),
          })
          if (result.ok) {
            setState((prev) => ({ ...prev, scan: result.body, loading: false }))
            setNote('环境检测完成')
          } else {
            setError(result.body?.error ?? `HTTP ${result.status}`)
          }
        } finally {
          setScanning(false)
        }
      }

      const act = async (path) => {
        setBusy(true)
        setError('')
        setNote('')
        try {
          const result = await api(path, { method: 'POST', body: '{}' }, 30000)
          if (!result.ok) {
            setError(result.body?.error ?? `HTTP ${result.status}`)
          } else if (typeof result.body?.message === 'string') {
            setNote(result.body.message)
          }
          await refresh()
        } finally {
          setBusy(false)
        }
      }

      const row = (label, hint, control) => h(Row, { label, hint, control })
      const scan = state.scan
      const endpoint = state.endpoint ?? {}
      const running = endpoint.running === true
      const managed = state.managed ?? {}
      const phase = managed.phase ?? 'idle'
      const managedAlive = managed.alive === true
      const starting = phase === 'starting' && !running
      const failed = phase === 'failed'
      const enabled = value.llamaEnabled === true
      const dot = state.loading
        ? 'sl-dot-wait'
        : running
          ? 'sl-dot-on'
          : starting
            ? 'sl-dot-wait'
            : 'sl-dot-off'
      const phaseText = {
        idle: '未托管进程',
        starting: '正在启动（预热权重中）',
        ready: '已就绪',
        failed: '启动失败',
      }[phase] ?? phase

      return h(
        'div',
        { className: 'sl-card' },
        h(
          'div',
          { className: 'sl-title' },
          h('span', { className: `sl-dot ${dot}` }),
          'llama-server 自定义模型 API（可选）',
          h(
            'button',
            {
              className: 'sl-btn',
              type: 'button',
              onClick: () => {
                void refresh()
                void scanNow()
              },
              disabled: busy || scanning,
              style: { marginLeft: 'auto' },
            },
            scanning ? '检测中…' : '刷新',
          ),
        ),
        h(
          'div',
          { className: 'sl-desc' },
          'DSH 始终只连本插件的「本机 STRATA」provider。开启后模型列表额外出现 llama-server 的模型，作为 STRATA 引擎不支持模型（如 Gemma4）的自定义模型 API 后端；选中它时由 STRATA 这一层转给本机 llama-server，其他模型继续由 STRATA 引擎处理。启用不会自动启动服务；环境检测只检查文件是否存在，不加载模型。',
        ),
        row(
          '启用 llama-server 自定义模型 API',
          '开启后模型选择器里会多出这个 llama-server 模型（如 Gemma4）；它不会替换 STRATA 引擎的模型。',
          h(Checkbox, {
            checked: enabled,
            disabled: locked,
            label: '启用 llama-server 自定义模型 API',
            onToggle: (next) => write('llamaEnabled', next),
          }),
        ),
        row(
          'llama-server.exe 路径',
          '例如 D:\\AI\\llama\\llama-server.exe',
          h(TextField, {
            value: value.llamaServerPath ?? '',
            disabled: locked,
            width: 'full',
            onCommit: (next) => write('llamaServerPath', next),
          }),
        ),
        row(
          '模型文件（GGUF）',
          '例如 RPBizkit-Gemma4-v2-26B-A4B.Q4_K_M.gguf',
          h(TextField, {
            value: value.llamaModelPath ?? '',
            disabled: locked,
            width: 'full',
            onCommit: (next) => write('llamaModelPath', next),
          }),
        ),
        row(
          'MTP / DFlash 草稿模型（可选）',
          '留空表示不使用投机解码；填写后按下面的方式与上限启动。',
          h(TextField, {
            value: value.llamaDraftPath ?? '',
            disabled: locked,
            width: 'full',
            onCommit: (next) => write('llamaDraftPath', next),
          }),
        ),
        row(
          '草稿解码方式',
          'draft-mtp 对应 llama-server --spec-type draft-mtp；draft-dflash2 为 DFlash2。',
          h(Select, {
            value: typeof value.llamaDraftType === 'string' ? value.llamaDraftType : 'draft-mtp',
            options: [
              { value: 'draft-mtp', label: 'draft-mtp（MTP）' },
              { value: 'draft-dflash2', label: 'draft-dflash2（DFlash2）' },
              { value: 'none', label: 'none（关闭投机解码）' },
            ],
            disabled: locked,
            label: '草稿解码方式',
            onChange: (next) => write('llamaDraftType', next),
          }),
        ),
        row(
          '草稿最大 token 数',
          '--spec-draft-n-max；0 表示不传。',
          h(NumberField, {
            value: value.llamaDraftMax ?? 4,
            min: 0,
            max: 16,
            step: 1,
            disabled: locked,
            onCommit: (next) => write('llamaDraftMax', next),
          }),
        ),
        row(
          'llama-server 端口',
          '只监听 127.0.0.1；默认 9931。',
          h(NumberField, {
            value: value.llamaPort ?? 9931,
            min: 1,
            max: 65535,
            step: 1,
            disabled: locked,
            onCommit: (next) => write('llamaPort', next),
          }),
        ),
        row(
          '上下文大小（token）',
          '--ctx-size；0 表示不传。默认 8192。',
          h(NumberField, {
            value: value.llamaContextSize ?? 8192,
            min: 0,
            max: 1048576,
            step: 1024,
            disabled: locked,
            onCommit: (next) => write('llamaContextSize', next),
          }),
        ),
        row(
          '模型别名',
          'OpenAI 端点 /v1/models 里显示的模型 id；留空取模型文件名。',
          h(TextField, {
            value: value.llamaAlias ?? '',
            disabled: locked,
            onCommit: (next) => write('llamaAlias', next),
          }),
        ),
        row(
          '追加参数',
          '空格分隔，默认 --jinja -fa on；写路径含空格时用双引号。',
          h(TextField, {
            value: value.llamaExtraArgs ?? '',
            disabled: locked,
            width: 'full',
            onCommit: (next) => write('llamaExtraArgs', next),
          }),
        ),
        h(
          'div',
          { className: 'sl-env-download-bar' },
          h(
            'button',
            {
              className: 'sl-btn',
              type: 'button',
              disabled: scanning || busy,
              onClick: () => void scanNow(),
            },
            scanning ? '检测中…' : '检测 llama-server 环境',
          ),
          h(
            'button',
            {
              className: 'sl-btn sl-btn-primary',
              type: 'button',
              disabled: busy || starting || managedAlive || !enabled,
              onClick: () => void act('/llama/start'),
            },
            starting ? '正在启动…' : running ? '已在运行' : managedAlive ? '已托管运行' : '启动 llama-server',
          ),
          h(
            'button',
            {
              className: 'sl-btn sl-btn-danger',
              type: 'button',
              disabled: busy || !(managedAlive || starting),
              onClick: () => void act('/llama/stop'),
            },
            '停止 llama-server',
          ),
        ),
        enabled
          ? null
          : h('div', { className: 'sl-hint' }, '请先勾选「启用 llama-server 自定义模型 API」再启动服务。'),
        scan === undefined
          ? null
          : h(
              'div',
              { className: 'sl-env-section' },
              h(
                'div',
                { className: 'sl-subtitle' },
                scan.ok === true
                  ? `环境检测通过（${scan.passedRequiredCount ?? 0}/${scan.requiredCount ?? 2} 项必装）`
                  : `环境检测：缺少 ${scan.missingCount ?? 0} 项必装`,
              ),
              h(
                'div',
                { className: 'sl-env-list' },
                (scan.items ?? []).map((item) =>
                  h(
                    'div',
                    { key: item.key, className: 'sl-env-item' },
                    h('span', { className: `sl-dot ${item.ok ? 'sl-dot-on' : 'sl-dot-off'}` }),
                    h(
                      'div',
                      { className: 'sl-env-item-body' },
                      h('div', { className: 'sl-label' }, `${item.label}${item.required ? '' : '（可选）'}`),
                      item.detail === '' || item.detail === undefined
                        ? null
                        : h('div', { className: 'sl-hint' }, item.detail),
                      item.path === '' || item.path === undefined
                        ? null
                        : h('div', { className: 'sl-mono sl-hint' }, item.path),
                    ),
                    h(
                      'span',
                      { className: item.ok ? 'sl-ok' : item.required ? 'sl-error' : 'sl-hint' },
                      item.ok ? '通过' : item.required ? '缺失' : '未就绪',
                    ),
                  ),
                ),
              ),
            ),
        h(
          'div',
          { className: 'sl-env-section' },
          h(
            'div',
            { className: 'sl-subtitle' },
            h('span', { className: `sl-dot ${dot}` }),
            'llama-server 服务状态',
            h('span', { className: 'sl-count' }, phaseText),
          ),
          h(
            'div',
            { className: 'sl-desc' },
            running
              ? `端点 ${state.baseUrl ?? ''} 已响应（${endpoint.latencyMs ?? '?'}ms）。模型：${(endpoint.models ?? []).join(', ') || '—'}`
              : `端点 ${state.baseUrl ?? ''} 无响应。${starting ? '进程已拉起，正在等端口。' : ''}`,
          ),
          h(
            'div',
            { className: 'sl-mono' },
            managedAlive ? `pid ${managed.pid ?? '?'}　已运行 ${Math.round((managed.uptimeMs ?? 0) / 1000)}s` : '当前没有由本插件托管的 llama-server 进程。',
          ),
          failed && managed.lastError
            ? h('div', { className: 'sl-error' }, `上次启动失败：${managed.lastError}`)
            : null,
          (managed.tail ?? []).length === 0
            ? null
            : h('div', { className: 'sl-log sl-mono' }, (managed.tail ?? []).slice(-24).join('\n')),
        ),
        note === '' ? null : h('div', { className: 'sl-ok' }, note),
        error === '' ? null : h('div', { className: 'sl-error' }, error),
      )
    }

    function SettingsPage({ form }) {
      const snapshot = useFormSnapshot(form)
      const value = snapshot.value ?? {}
      const [modelsVersion, setModelsVersion] = React.useState(0)
      const onModelsChanged = React.useCallback(() => setModelsVersion((version) => version + 1), [])
      // status 不是 ready（还在加载 / 宿主没给这个 ns）或不可写时，整页置灰。
      const locked = snapshot.status !== 'ready' || snapshot.writable === false

      const write = (field, next) => {
        void form.set(field, next)
      }

      const switchRow = (field, label, hint) =>
        h(Row, {
          key: field,
          label,
          hint,
          control: h(Checkbox, {
            checked: value[field] === true,
            disabled: locked,
            label,
            onToggle: (next) => write(field, next),
          }),
        })

      const textRow = (field, label, hint, width) =>
        h(Row, {
          key: field,
          label,
          hint,
          control: h(TextField, {
            value: value[field] ?? '',
            disabled: locked,
            width,
            onCommit: (next) => write(field, next),
          }),
        })

      const numberRow = (field, label, hint, min, max, step) =>
        h(Row, {
          key: field,
          label,
          hint,
          control: h(NumberField, {
            value: value[field] ?? 0,
            min,
            max,
            step,
            disabled: locked,
            onCommit: (next) => write(field, next),
          }),
        })

      const selectRow = (field, label, hint, options) =>
        h(Row, {
          key: field,
          label,
          hint,
          control: h(Select, {
            value: typeof value[field] === 'string' ? value[field] : '',
            options,
            disabled: locked,
            label,
            onChange: (next) => write(field, next),
          }),
        })

      const statusBanner =
        snapshot.status === 'loading'
          ? h('div', { className: 'sl-banner' }, '正在读取插件配置…')
          : snapshot.status !== 'ready'
            ? h(
                'div',
                { className: 'sl-banner sl-banner-error' },
                `配置不可用（status=${snapshot.status}）。插件可能未加载或命名空间未注册，此页暂时只读。`,
              )
            : snapshot.writable === false
              ? h('div', { className: 'sl-banner' }, '这份配置当前不可写（可能来自 cordis.patch.yml 的静态值），字段只读。')
              : null

      return h(
        'div',
        { className: 'sl-page' },
        statusBanner,
        h(EnvCheckPanel, { form, onModelsChanged }),
        h(LlamaPanel, { form }),
        h(StatusCard),

        h(
          Section,
          {
            title: '接入',
            desc: '这里改的是模型如何出现在 DSH 的模型选择器里。改完重新打开一次选择器即可看到。',
            count: 8,
          },
          switchRow('enabled', '启用本插件', '关掉后不再注册 provider、不暴露工具、不托管引擎。'),
          textRow('providerId', 'provider 路由名', '模型在选择器里显示为 <路由名>/<模型 id>。改名会重新注册整条 route。'),
          textRow('displayName', '展示名', '选择器里看到的名字。'),
          textRow('baseUrl', '端点地址', 'STRATA 的 OpenAI 兼容根地址。', 'wide'),
          textRow('modelId', '固定模型 id', '留空表示自动取端点上第一个模型。', 'wide'),
          numberRow('contextWindow', '上下文窗口', '声明给宿主的 token 预算，宿主用它判断压缩时机。', 1024, 1048576, 1024),
          numberRow('maxOutput', '最大输出', '单次回复的输出 token 上限；请求里没给 max_tokens 时用它兜底。', 256, 262144, 256),
          numberRow('streamIdleTimeoutMs', '流空闲超时(ms)', '这么久没有新数据就中断本轮，防止本地引擎卡死。', 10000, 3600000, 1000),
        ),

        h(
          Section,
          {
            title: '引擎托管',
            desc: '插件可以自己拉起 STRATA 进程。端口上已有服务时会拒绝重复启动，也不会去杀不是你托管的那一个。',
            count: 9,
          },
          switchRow('manageEngine', '允许托管引擎', '关掉后本插件只做纯客户端。'),
          switchRow('autoStart', '加载时自动启动', '探测不到端点就自己拉起来（冷启动要占内存与显存）。'),
          textRow('strataRoot', '安装根目录', '含 _control* 控制端目录与 configs 的那个目录。', 'wide'),
          textRow('configFile', '配置文件', '留空表示在 <安装根>/configs 下自动挑一个。', 'wide'),
          numberRow('port', '端口', '启动时传给引擎的 --port。', 1, 65535, 1),
          textRow('host', '监听地址', '127.0.0.1 仅本机；0.0.0.0 允许局域网访问（务必配 api 密钥）。'),
          numberRow('startupWaitSeconds', '启动等待(秒)', '引擎预热权重可能要几十秒。按钮不会卡住，这里只影响「多久算超时」。', 5, 900, 5),
          switchRow('forceKill', '强制结束进程树', '停止时用 taskkill /T /F，保证 strata.exe 不留在显存里。'),
          textRow('extraArgs', '额外命令行参数', '空格分隔，含空格的路径用双引号包住。追加在其它参数之后。', 'full'),
        ),

        h(
          Section,
          {
            title: '引擎运行时参数',
            desc: '这些是 server.py 的启动开关，改动后需要重启引擎才生效（不是每次请求生效）。',
            count: 12,
            defaultOpen: false,
          },
          numberRow('parallel', '并发槽位 --parallel', '0 表示不传，用引擎配置里的值。', 0, 64, 1),
          numberRow('maxQueue', '排队上限 --max-queue', '-1 表示不传；0 表示拒绝过载请求。', -1, 1000, 1),
          numberRow('queueTimeoutSeconds', '排队超时(秒) --queue-timeout', '0 表示不传（引擎默认不设超时）。', 0, 600, 1),
          switchRow('lazy', '延迟加载 --lazy', 'API 先起来，模型等第一个请求才加载（省显存）。'),
          numberRow('idleUnloadSeconds', '空闲卸载(秒) --idle-unload', '0 表示永不卸载；>0 时长时间无请求就让出显存。', 0, 86400, 30),
          numberRow('minFreeVramMib', '最低空闲显存(MiB) --min-free-vram-mib', '0 表示总是加载；不足则回 503。', 0, 32768, 256),
          switchRow('strictModel', '严格模型名 --strict-model', "拒绝 'model' 不是已加载模型的请求。"),
          switchRow('apiMonitor', '请求监视器 --api-monitor', '在内存里保留最近 100 次请求的提示与回答，可在 /api-monitor 查看。'),
          switchRow('fitMaxTokens', '压缩超长 max_tokens', '提示+max_tokens 超出上下文时压缩而不是回 400。关掉则严格回 400。'),
          switchRow('offline', '离线模式 --offline', '不抓取远程图片 URL、不起 MCP 子进程。'),
          textRow('slotSavePath', '槽位存取目录 --slot-save-path', '填了才启用 POST /slots/0?action=save|restore。', 'wide'),
          switchRow('loopDirectT1', '直连单遍 --loop-direct-t1', '非思考请求按 loop_passes=1 跑，少一层循环。'),
        ),

        h(ModelParamSections, { modelsVersion }),
      )
    }

    const MODEL_REQUEST_FIELDS = [
      { key: 'temperature', type: 'number', label: 'temperature', hint: '0–2，越低越稳定。', min: 0, max: 2, step: 0.05 },
      { key: 'topP', type: 'number', label: 'top_p', hint: '0–1， nucleus 采样。', min: 0, max: 1, step: 0.05 },
      { key: 'topK', type: 'number', label: 'top_k', hint: '0 表示不发（用引擎默认）。常见 20–100。', min: 0, max: 200, step: 1 },
      { key: 'minP', type: 'number', label: 'min_p', hint: '0 表示不发。相对最高概率的最低阈值，比 top_p 更保守。', min: 0, max: 1, step: 0.01 },
      { key: 'presencePenalty', type: 'number', label: 'presence_penalty', hint: '0 表示不发。-2–2，正值抑制重复话题。', min: -2, max: 2, step: 0.1 },
      { key: 'frequencyPenalty', type: 'number', label: 'frequency_penalty', hint: '0 表示不发。-2–2，正值抑制重复用词。', min: -2, max: 2, step: 0.1 },
      { key: 'repeatPenalty', type: 'number', label: 'repeat_penalty', hint: '1 表示不发（等价关闭）。llama.cpp 口径，>1 抑制重复。', min: 0.5, max: 2, step: 0.05 },
      { key: 'seed', type: 'number', label: 'seed', hint: '-1 表示每次随机（不发该字段）；≥0 固定种子，可复现同一回答。', min: -1, step: 1 },
      { key: 'stopSequences', type: 'text', label: '停止串', hint: '逗号分隔，例如 <|im_end|>,</s>。命中即停止生成。', width: 'wide' },
      { key: 'exposeReasoning', type: 'switch', label: '显示思考过程', hint: '把引擎的 reasoning_content 作为推理块喂给宿主。' },
      { key: 'disableThinking', type: 'switch', label: '关闭引擎思考', hint: '发送 chat_template_kwargs.enable_thinking=false，速度更快但不思考。' },
    ]

    const MODEL_ENGINE_FIELDS = [
      { key: 'engineKv', type: 'select', label: 'KV cache 精度 --kv', hint: '不动＝沿用配置里的值。int8/q4_0 更省显存，fp16 精度最高。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'fp16', label: 'fp16' }, { value: 'int8', label: 'int8' },
        { value: 'q4_0', label: 'q4_0' }, { value: 'fp8', label: 'fp8' }, { value: 'k8v4', label: 'k8v4' },
      ] },
      { key: 'engineMaxContext', type: 'number', label: '上下文长度 --max-context', hint: '0 表示不动。加长会显著多吃显存与内存。', min: 0, max: 1048576, step: 1024 },
      { key: 'engineKvResident', type: 'number', label: 'KV 驻留 --kv-resident', hint: '0 表示不动。常驻显存的 KV token 数。', min: 0, max: 262144, step: 1024 },
      { key: 'enginePrefill', type: 'select', label: 'prefill 分块 --prefill', hint: '不动＝沿用配置。auto 让引擎按空闲显存挑块大小。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'auto', label: 'auto' }, { value: '2048', label: '2048' },
        { value: '4096', label: '4096' }, { value: '8192', label: '8192' }, { value: 'auto:16384', label: 'auto:16384' }, { value: 'auto:32768', label: 'auto:32768' },
      ] },
      { key: 'enginePromptCache', type: 'number', label: 'prompt cache 槽 --prompt-cache', hint: '-1 表示不动。每个槽约 118MB，多留几个能省重复 prefill。', min: -1, max: 64, step: 1 },
      { key: 'engineExpertCache', type: 'select', label: '专家缓存 --expert-cache', hint: '不动＝沿用配置。auto 让引擎按显存剩余决定驻留多少专家。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'auto', label: 'auto' }, { value: '0', label: '0（全部走内存）' },
        { value: '32', label: '32' }, { value: '64', label: '64' }, { value: '96', label: '96' }, { value: '128', label: '128' },
        { value: '192', label: '192' }, { value: '256', label: '256' },
      ] },
      { key: 'engineSpec', type: 'number', label: '投机解码窗口 --spec', hint: '-1 不动。每步猜几个 token，越大越快也越容易猜错。', min: -1, max: 16, step: 1 },
      { key: 'engineDraftConf', type: 'number', label: 'draft 置信阈值 --draft-conf', hint: '0 不动。低于该置信度就不采纳草稿。', min: 0, max: 1, step: 0.05 },
      { key: 'engineDraftCap', type: 'number', label: 'draft 上限 --draft-cap', hint: '0 不动。单步最多草稿几个 token。', min: 0, max: 16, step: 1 },
      { key: 'engineVramReserveMib', type: 'number', label: '显存保留 --vram-reserve-mib', hint: '-1 不动。给系统/别的程序留出的显存。', min: -1, max: 8192, step: 64 },
      { key: 'engineExpertPlacement', type: 'select', label: '专家存放位置', hint: '一台机器只能选一种。resident＝RAM 里留常驻副本；mmap＝交给系统页缓存按需读盘。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'resident', label: 'RAM 常驻副本（--resident-experts）' }, { value: 'mmap', label: '系统页缓存（--mmap-experts）' },
      ] },
      { key: 'engineDraft', type: 'select', label: '投机解码方式 --draft', hint: '不动＝沿用配置的 drafting。改这里会同步改写 config 的 drafting 键。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'mtp', label: 'mtp' }, { value: 'dflash2', label: 'dflash2' },
        { value: 'auto', label: 'auto（两者都加载）' }, { value: 'none', label: 'none（关掉）' },
      ] },
      { key: 'engineVision', type: 'select', label: '视觉通道 --vision', hint: '不动＝沿用配置。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'on', label: '开启' }, { value: 'off', label: '关闭' },
      ] },
      { key: 'engineRopeScaling', type: 'select', label: 'RoPE 缩放 --rope-scaling', hint: '不动＝沿用配置。超出原生上下文时才需要。', options: [
        { value: '', label: '不动（沿用配置）' }, { value: 'none', label: 'none' }, { value: 'linear', label: 'linear' }, { value: 'yarn', label: 'yarn' },
      ] },
      { key: 'engineRopeScale', type: 'number', label: 'RoPE 倍率 --rope-scale', hint: '0 不动。linear/yarn 下的上下文外推倍数。', min: 0, max: 16, step: 0.5 },
      { key: 'engineLoopPasses', type: 'number', label: 'loop 遍数 --loop-passes', hint: '0 不动。loop 模型的内部循环次数（2–8）。', min: 0, max: 8, step: 1 },
      { key: 'engineBatch', type: 'number', label: '批大小 --batch', hint: '0 不动。', min: 0, max: 64, step: 1 },
      { key: 'engineSlots', type: 'number', label: '并行槽 --slots', hint: '1 表示不动（单槽）。>1 让引擎同时处理多个请求。', min: 1, max: 8, step: 1 },
      { key: 'engineTemperature', type: 'number', label: '引擎温度 --temperature', hint: '-1 不动。引擎侧采样温度，与「推理参数」里的请求级 temperature 不同。', min: -1, max: 2, step: 0.05 },
      { key: 'engineTopP', type: 'number', label: '引擎 top_p --top-p', hint: '0 不动。', min: 0, max: 1, step: 0.05 },
      { key: 'engineTopK', type: 'number', label: '引擎 top_k --top-k', hint: '0 不动。', min: 0, max: 200, step: 1 },
      { key: 'engineMinP', type: 'number', label: '引擎 min_p --min-p', hint: '0 不动。', min: 0, max: 1, step: 0.01 },
      { key: 'engineRepeatPenalty', type: 'number', label: '引擎 repeat_penalty --repeat-penalty', hint: '0 不动。', min: 0, max: 2, step: 0.05 },
      { key: 'engineSeed', type: 'number', label: '引擎种子 --seed', hint: '-2 不动；-1 表示每次随机；≥0 固定种子。', min: -2, max: 2147483647, step: 1 },
      { key: 'engineExtraArgs', type: 'text', label: '追加引擎参数', hint: '写进 config json 的 args 末尾，空格分隔。上面没覆盖到的 --xxx 都可以塞这里。', width: 'full' },
    ]

    /**
     * 模型档案区：模型选择器 + 当前模型专属的「推理参数」「引擎参数」两栏。
     * 标题里写明当前模型名；每个模型保存自己的 params，切换模型互不覆盖。
     */
    function ModelParamSections({ modelsVersion }) {
      const [registry, setRegistry] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')

      const refresh = React.useCallback(async () => {
        setLoading(true)
        const result = await api('/models', { method: 'GET' }, 15000)
        setLoading(false)
        if (!result.ok) {
          setError(result.body?.error ?? `读取模型档案失败：HTTP ${result.status}`)
          return
        }
        setError('')
        setRegistry(result.body)
      }, [])

      React.useEffect(() => {
        void refresh()
      }, [refresh, modelsVersion])

      const profiles = Array.isArray(registry?.profiles) ? registry.profiles : []
      const active = profiles.find((profile) => profile.id === registry?.activeId)
        ?? profiles.find((profile) => profile.available !== false)
        ?? profiles[0]

      const applyResponse = (body) => {
        if (body && Array.isArray(body.profiles)) {
          setRegistry({ modelDir: body.modelDir, activeId: body.activeId, profiles: body.profiles })
        }
      }

      const changeActive = async (id) => {
        if (id === '' || id === active?.id) return
        setError('')
        const result = await api('/models/active', { method: 'POST', body: JSON.stringify({ id }) }, 15000)
        if (!result.ok) {
          setError(result.body?.error ?? `切换模型失败：HTTP ${result.status}`)
          void refresh()
          return
        }
        applyResponse(result.body)
      }

      const commit = async (field, value) => {
        if (!active) return
        setError('')
        // 先本地更新，再落盘；失败时重读 registry 恢复真实状态。
        setRegistry((previous) => (previous === null ? previous : {
          ...previous,
          profiles: previous.profiles.map((profile) => (
            profile.id === active.id
              ? { ...profile, params: { ...profile.params, [field]: value } }
              : profile
          )),
        }))
        const result = await api(
          '/models/params',
          { method: 'POST', body: JSON.stringify({ id: active.id, params: { [field]: value } }) },
          15000,
        )
        if (!result.ok) {
          setError(result.body?.error ?? `保存模型参数失败：HTTP ${result.status}`)
          void refresh()
          return
        }
        applyResponse(result.body)
      }

      const buildRow = (meta) => {
        if (!active) return null
        const current = active.params?.[meta.key]
        let control
        if (meta.type === 'number') {
          control = h(NumberField, {
            value: typeof current === 'number' ? current : 0,
            min: meta.min,
            max: meta.max,
            step: meta.step,
            disabled: loading,
            onCommit: (next) => void commit(meta.key, next),
          })
        } else if (meta.type === 'text') {
          control = h(TextField, {
            value: typeof current === 'string' ? current : '',
            disabled: loading,
            width: meta.width,
            onCommit: (next) => void commit(meta.key, next),
          })
        } else if (meta.type === 'switch') {
          control = h(Checkbox, {
            checked: current === true,
            disabled: loading,
            label: meta.label,
            onToggle: (next) => void commit(meta.key, next),
          })
        } else {
          control = h(Select, {
            value: typeof current === 'string' ? current : '',
            options: meta.options,
            disabled: loading,
            label: meta.label,
            onChange: (next) => void commit(meta.key, next),
          })
        }
        return h(Row, { key: meta.key, label: meta.label, hint: meta.hint, control })
      }

      if (registry === null) {
        return h('div', { className: 'sl-banner' }, error !== '' ? error : '正在读取模型档案…')
      }
      if (profiles.length === 0) {
        return h(
          'div',
          { className: 'sl-banner sl-banner-error' },
          error !== '' ? error : '还没有注册任何引擎支持的模型。请在上方「启动环境检查」里填写模型文件夹并扫描；或确认 STRATA configs 里已有可用配置。',
        )
      }

      const activeLabel = active?.label ?? active?.id ?? '未选择'
      const modelSelect = h(
        'select',
        {
          className: 'sl-select',
          value: active?.id ?? '',
          disabled: loading,
          'aria-label': '选择当前模型',
          onChange: (event) => void changeActive(event.target.value),
        },
        profiles.map((profile) => h(
          'option',
          { key: profile.id, value: profile.id },
          `${profile.label ?? profile.id}${profile.available === false ? '（文件不全）' : ''}`,
        )),
      )

      return h(
        'div',
        null,
        error !== '' ? h('div', { className: 'sl-banner sl-banner-error' }, error) : null,
        h(
          'div',
          { className: 'sl-card' },
          h('div', { className: 'sl-title' }, '当前模型'),
          h('div', { className: 'sl-desc' }, '选择要配置和运行的模型。下面标着「当前模型」的两栏只编辑这一个模型的参数，与其它模型互不影响。'),
          h(
            Row,
            {
              label: '模型',
              hint: '扫描到的受支持模型都会注册到这里；选一个作为当前模型。',
              control: modelSelect,
            },
          ),
          active?.configFile
            ? h('div', { className: 'sl-hint sl-mono' }, `config: ${active.configFile}`)
            : null,
        ),
        h(
          Section,
          {
            title: `当前模型的推理参数 — ${activeLabel}`,
            desc: '只对当前模型生效；随每次请求带给引擎。其它模型的推理参数在切换模型后单独设置。',
            count: MODEL_REQUEST_FIELDS.length,
          },
          MODEL_REQUEST_FIELDS.map((meta) => buildRow(meta)),
        ),
        h(
          Section,
          {
            title: `当前模型的引擎参数（strata-q4-lite.exe） — ${activeLabel}`,
            desc: '只对当前模型生效，写入该模型专属的派生配置（原名 + .dsh.json），原始配置不会被改；全部默认（不动）时沿用原配置。改完必须重启引擎生效。',
            count: MODEL_ENGINE_FIELDS.length,
            defaultOpen: false,
          },
          MODEL_ENGINE_FIELDS.map((meta) => buildRow(meta)),
        ),
      )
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

    /**
     * 启动环境检查区（「本机 STRATA」设置页内、引擎状态卡片上方的独立卡片）：
     * 指定安装根 → 自动扫描必需文件 → 缺项时给出官方引擎包供选择并下载。
     * 只做本地扫描与官方下载，不启动引擎、不加载模型。
     */
    function EnvCheckPanel({ form, onModelsChanged }) {
      const [root, setRoot] = React.useState('')
      const [modelDir, setModelDir] = React.useState('')
      const [infoLoaded, setInfoLoaded] = React.useState(false)
      const [scanning, setScanning] = React.useState(false)
      const [scan, setScan] = React.useState(null)
      const [scanError, setScanError] = React.useState('')
      const [options, setOptions] = React.useState(null)
      const [optionsLoading, setOptionsLoading] = React.useState(false)
      const [optionsError, setOptionsError] = React.useState('')
      const [selections, setSelections] = React.useState({})
      const [job, setJob] = React.useState(null)
      const [downloadError, setDownloadError] = React.useState('')
      const [modelScanning, setModelScanning] = React.useState(false)
      const [modelScan, setModelScan] = React.useState(null)
      const [modelError, setModelError] = React.useState('')
      const requestIdRef = React.useRef(0)
      const optionsRequestRef = React.useRef(0)
      const modelRequestRef = React.useRef(0)
      const lastScannedRef = React.useRef('')
      const lastModelScanRef = React.useRef('')
      const running = job?.state === 'running'

      const loadOptions = React.useCallback(async (target) => {
        const requestId = ++optionsRequestRef.current
        setOptionsLoading(true)
        setOptionsError('')
        const result = await api(
          `/env/options?root=${encodeURIComponent(target)}`,
          { method: 'GET' },
          25000,
        )
        if (requestId !== optionsRequestRef.current) return
        setOptionsLoading(false)
        if (!result.ok) {
          setOptions(null)
          setOptionsError(result.body?.error ?? `HTTP ${result.status}`)
          return
        }
        setOptions(result.body)
        setSelections((previous) => {
          const next = { ...previous }
          for (const component of result.body?.components ?? []) {
            const availableKeys = new Set((component.options ?? []).map((option) => option.key))
            if (!availableKeys.has(next[component.componentId])) {
              next[component.componentId] = component.recommendedKey ?? ''
            }
          }
          return next
        })
      }, [])

      const scanNow = React.useCallback(
        async (targetInput) => {
          const target = (typeof targetInput === 'string' ? targetInput : root).trim()
          if (target === '') {
            setScan(null)
            setScanError('请先填写 STRATA 引擎文件夹位置')
            return
          }
          if (running) return
          lastScannedRef.current = target
          optionsRequestRef.current += 1
          const requestId = ++requestIdRef.current
          setScanning(true)
          setScanError('')
          setOptions(null)
          setOptionsError('')
          setDownloadError('')
          const result = await api('/env/scan', { method: 'POST', body: JSON.stringify({ root: target }) }, 20000)
          if (requestId !== requestIdRef.current) return
          setScanning(false)
          if (!result.ok) {
            setScan(null)
            setScanError(result.body?.error ?? `HTTP ${result.status}`)
            return
          }
          setScan(result.body)
          const resolvedRoot = typeof result.body.root === 'string' ? result.body.root : target
          if (form && typeof form.set === 'function') {
            const snapshot = form.getSnapshot?.()
            if (snapshot?.writable !== false && snapshot?.value?.strataRoot !== resolvedRoot) {
              void form.set('strataRoot', resolvedRoot)
            }
          }
          if (result.body.needsDownload) void loadOptions(target)
        },
        [form, loadOptions, root, running],
      )

      const scanModelsNow = React.useCallback(
        async (targetInput) => {
          const target = (typeof targetInput === 'string' ? targetInput : modelDir).trim()
          const rootTarget = root.trim()
          if (target === '') {
            setModelScan(null)
            setModelError('请先填写模型文件夹位置')
            return
          }
          if (rootTarget === '') {
            setModelScan(null)
            setModelError('请先填写 STRATA 引擎文件夹位置')
            return
          }
          const key = `${rootTarget}\u0000${target}`
          lastModelScanRef.current = key
          const requestId = ++modelRequestRef.current
          setModelScanning(true)
          setModelError('')
          const result = await api(
            '/models/scan',
            { method: 'POST', body: JSON.stringify({ root: rootTarget, modelDir: target }) },
            30000,
          )
          if (requestId !== modelRequestRef.current) return
          setModelScanning(false)
          if (!result.ok) {
            setModelScan(null)
            setModelError(result.body?.error ?? `HTTP ${result.status}`)
            return
          }
          setModelScan(result.body)
          if (form && typeof form.set === 'function') {
            const snapshot = form.getSnapshot?.()
            if (snapshot?.writable !== false && snapshot?.value?.modelDir !== target) {
              void form.set('modelDir', target)
            }
          }
          if (typeof onModelsChanged === 'function') onModelsChanged()
        },
        [form, modelDir, onModelsChanged, root],
      )

      React.useEffect(() => {
        let cancelled = false
        void (async () => {
          const result = await api('/env/info', { method: 'GET' }, 10000)
          if (cancelled) return
          if (result.ok && typeof result.body?.defaultRoot === 'string') {
            setRoot((previous) => (previous === '' ? result.body.defaultRoot : previous))
          }
          if (result.ok && typeof result.body?.modelDir === 'string') {
            setModelDir((previous) => (previous === '' ? result.body.modelDir : previous))
          } else if (!result.ok) {
            setScanError(result.body?.error ?? `读取默认目录失败：HTTP ${result.status}`)
          }
          setInfoLoaded(true)
        })()
        return () => {
          cancelled = true
        }
      }, [])

      // 修改路径后稍等再自动扫描；按回车或点按钮会立刻扫描。
      React.useEffect(() => {
        if (!infoLoaded) return undefined
        const target = root.trim()
        if (target === '') {
          setScan(null)
          return undefined
        }
        if (target === lastScannedRef.current) return undefined
        const timer = setTimeout(() => {
          void scanNow(target)
        }, 650)
        return () => clearTimeout(timer)
      }, [root, infoLoaded, scanNow])

      // 模型文件夹变化后稍等再自动扫描；依赖 root 是因为 configs 里的模型路径可能随引擎目录变化。
      React.useEffect(() => {
        if (!infoLoaded) return undefined
        const target = modelDir.trim()
        if (target === '') {
          setModelScan(null)
          return undefined
        }
        const rootTarget = root.trim()
        if (rootTarget === '') return undefined
        const key = `${rootTarget}\u0000${target}`
        if (key === lastModelScanRef.current) return undefined
        const timer = setTimeout(() => {
          void scanModelsNow(target)
        }, 650)
        return () => clearTimeout(timer)
      }, [modelDir, root, infoLoaded, scanModelsNow])

      React.useEffect(() => {
        if (job?.state !== 'running') return undefined
        let cancelled = false
        const timer = setInterval(() => {
          void (async () => {
            const result = await api('/env/download/status', { method: 'GET' }, 10000)
            if (cancelled) return
            if (result.ok && result.body?.job) setJob(result.body.job)
            else if (!result.ok) setDownloadError(result.body?.error ?? `HTTP ${result.status}`)
          })()
        }, 1000)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [job?.state])

      React.useEffect(() => {
        if (job?.state === 'done') {
          setDownloadError('')
          const target = job.root ?? root.trim()
          lastScannedRef.current = ''
          void scanNow(target)
        } else if (job?.state === 'error') {
          setDownloadError(job.error ?? '下载失败')
        }
      }, [job?.state, job?.jobId])

      const startDownload = async () => {
        const target = root.trim()
        if (target === '') return
        setDownloadError('')
        setJob(null)
        const chosen = {}
        for (const component of options?.components ?? []) {
          const key = selections[component.componentId] ?? component.recommendedKey
          if (typeof key === 'string' && key !== '') chosen[component.componentId] = key
        }
        const result = await api(
          '/env/download',
          { method: 'POST', body: JSON.stringify({ root: target, selections: chosen }) },
          15000,
        )
        if (!result.ok) {
          setDownloadError(result.body?.error ?? `HTTP ${result.status}`)
          return
        }
        setJob(result.body.job)
      }

      const components = options?.components ?? []
      const controlNeeded = options?.control?.needed === true
      const controlInfo = options?.control
      const componentsReady = components.every(
        (component) =>
          (component.options ?? []).length > 0 &&
          typeof (selections[component.componentId] ?? component.recommendedKey) === 'string',
      )
      const controlReady =
        !controlNeeded || (controlInfo?.canInstall === true && controlInfo?.package != null)
      const anyTask = components.length > 0 || controlNeeded
      const canDownload =
        options !== null &&
        options.platformSupported !== false &&
        !running &&
        !scanning &&
        !optionsLoading &&
        componentsReady &&
        controlReady &&
        anyTask
      let totalDownload = 0
      if (controlNeeded && controlInfo?.canInstall === true) {
        totalDownload += controlInfo.package?.size ?? 0
      }
      for (const component of components) {
        const key = selections[component.componentId] ?? component.recommendedKey
        const selected = (component.options ?? []).find((option) => option.key === key)
        if (selected) totalDownload += selected.size ?? 0
      }

      const missingItems = (scan?.items ?? []).filter((item) => !item.ok)
      const scanCard =
        scan === null
          ? null
          : h(
              'div',
              { className: 'sl-env-section' },
              h(
                'div',
                { className: 'sl-subtitle' },
                scan.ok ? '扫描结果：引擎文件完整' : `扫描结果：缺少 ${scan.missingCount} 项`,
                h('span', { className: 'sl-count' }, `${scan.passedRequiredCount}/${scan.requiredCount} 项必装通过`),
              ),
              h(
                'div',
                { className: 'sl-desc' },
                scan.ok
                  ? '所有必需的引擎文件都已就绪。'
                  : scan.exists === false
                    ? '该目录不存在。请填写一个已存在的文件夹（可以是空文件夹），修改后会自动扫描。'
                    : `下面标红的 ${scan.missingCount} 项为缺失的必需引擎文件。`,
              ),
              missingItems.length > 0
                ? h(
                    'div',
                    { className: 'sl-env-list' },
                    missingItems.map((item) =>
                  h(
                    'div',
                    { key: item.key, className: 'sl-env-item' },
                    h('span', {
                      className: `sl-dot ${item.ok ? 'sl-dot-on' : item.required ? 'sl-dot-off' : 'sl-dot-wait'}`,
                    }),
                    h(
                      'div',
                      { className: 'sl-env-item-body' },
                      h(
                        'div',
                        { className: 'sl-label' },
                        item.label,
                        item.required ? null : h('span', { className: 'sl-count' }, ' 可选'),
                      ),
                      h('div', { className: 'sl-mono sl-hint' }, item.path),
                      item.detail === '' || item.detail == null
                        ? null
                        : h(
                            'div',
                            { className: item.ok ? 'sl-hint' : item.required ? 'sl-error' : 'sl-warn' },
                            item.detail,
                          ),
                    ),
                    h(
                      'span',
                      { className: item.ok ? 'sl-ok' : item.required ? 'sl-error' : 'sl-warn' },
                      item.ok ? '正常' : item.required ? '缺失' : '未就绪',
                    ),
                  ),
                ),
                  )
                : null,
              scan.ok && scan.configCount === 0
                ? h(
                    'div',
                    { className: 'sl-banner' },
                    '引擎文件已齐全，但 configs 目录里还没有启动配置。首次启动 STRATA 时会生成，或在「本机 STRATA」设置页指定配置文件。',
                  )
                : null,
            )

      let downloadCard = null
      if (scan !== null && scan.needsDownload) {
        const rows = []
        if (optionsLoading) {
          rows.push(h('div', { className: 'sl-desc' }, '正在读取官方引擎清单并校验签名…'))
        }
        if (optionsError !== '') {
          rows.push(h('div', { className: 'sl-banner sl-banner-error' }, `读取下载选项失败：${optionsError}`))
        }
        if (options?.platformSupported === false) {
          rows.push(
            h(
              'div',
              { className: 'sl-banner sl-banner-error' },
              `当前平台（${options.platform}）在官方清单里没有可用引擎包。`,
            ),
          )
        }
        if (options?.gpu) {
          rows.push(
            h(
              'div',
              { className: 'sl-hint' },
              `检测到显卡：${options.gpu.name}（驱动 ${options.gpu.driver}），已按兼容性预选引擎包。`,
            ),
          )
        }
        if (options && controlNeeded) {
          if (controlInfo?.canInstall === false) {
            rows.push(h('div', { className: 'sl-warn' }, controlInfo.blockedReason))
          } else if (controlInfo?.package) {
            rows.push(
              h(
                'div',
                { className: 'sl-desc' },
                `将一并安装控制端 ${controlInfo.package.version}（下载 ${formatBytes(
                  controlInfo.package.size,
                )}，解压后约 ${formatBytes(controlInfo.package.installedBytes)}）。`,
              ),
            )
          }
        }
        for (const component of components) {
          const value = selections[component.componentId] ?? component.recommendedKey ?? ''
          const optionsForComponent = component.options ?? []
          const selector =
            optionsForComponent.length > 0
              ? h(
                  'select',
                  {
                    className: 'sl-select sl-env-select',
                    value,
                    disabled: running,
                    'aria-label': `${component.componentId} 引擎版本`,
                    onChange: (event) =>
                      setSelections((previous) => ({
                        ...previous,
                        [component.componentId]: event.target.value,
                      })),
                  },
                  optionsForComponent.map((option) =>
                    h('option', { key: option.key, value: option.key }, option.label),
                  ),
                )
              : h('span', { className: 'sl-error' }, component.note || '没有可用的引擎包')
          rows.push(
            h(
              'div',
              { key: component.componentId, className: 'sl-env-download-row' },
              h(
                'div',
                { className: 'sl-text' },
                h('div', { className: 'sl-label' }, component.label),
                h(
                  'div',
                  { className: 'sl-hint' },
                  `安装到 ${
                    component.shape ? `components/shapes/${component.shape}/engine` : 'components/engine'
                  }。${component.note ? component.note : '请选择匹配你显卡后端的引擎包。'}`,
                ),
              ),
              h('div', { className: 'sl-control' }, selector),
            ),
          )
        }
        if (options && anyTask) {
          rows.push(
            h(
              'div',
              { className: 'sl-env-download-bar' },
              h(
                'button',
                {
                  className: 'sl-btn sl-btn-primary',
                  type: 'button',
                  disabled: !canDownload,
                  onClick: () => void startDownload(),
                },
                running
                  ? '下载中…'
                  : `下载引擎${totalDownload > 0 ? `（${formatBytes(totalDownload)}）` : ''}`,
              ),
              h('span', { className: 'sl-hint' }, '只下载缺失的官方引擎文件；已有文件不会覆盖。'),
            ),
          )
        }
        if (job) {
          rows.push(
            h(
              'div',
              { className: 'sl-env-job' },
              h('div', { className: 'sl-label' }, job.label || '下载任务'),
              job.currentFile ? h('div', { className: 'sl-hint' }, job.currentFile) : null,
              job.totalBytes > 0
                ? h(
                    'div',
                    { className: 'sl-progress' },
                    h('div', {
                      className: 'sl-progress-bar',
                      style: { width: `${Math.max(0, Math.min(100, job.percent ?? 0))}%` },
                    }),
                  )
                : null,
              job.totalBytes > 0
                ? h(
                    'div',
                    { className: 'sl-hint' },
                    `${job.percent ?? 0}% · ${formatBytes(job.completedBytes ?? 0)} / ${formatBytes(
                      job.totalBytes,
                    )}${job.filesTotal > 0 ? ` · ${job.filesDone ?? 0}/${job.filesTotal} 个文件` : ''}`,
                  )
                : null,
              job.state === 'error' && job.error ? h('div', { className: 'sl-error' }, job.error) : null,
              job.state === 'done' ? h('div', { className: 'sl-ok' }, job.message || '完成') : null,
            ),
          )
        }
        if (downloadError !== '') {
          rows.push(h('div', { className: 'sl-banner sl-banner-error' }, downloadError))
        }
        downloadCard = h(
          'div',
          { className: 'sl-env-section' },
          h('div', { className: 'sl-subtitle' }, '下载缺失的引擎文件'),
          h(
            'div',
            { className: 'sl-desc' },
            '从 STRATA 官方签名的引擎清单下载对应引擎组件并解压到安装根；不启动引擎，也不加载模型。',
          ),
          ...rows,
        )
      }

      const matchedModels = Array.isArray(modelScan?.matched) ? modelScan.matched : []
      const usableModels = matchedModels.filter((item) => item.available === true)
      const unsupportedConfigs = Array.isArray(modelScan?.unsupported) ? modelScan.unsupported : []
      const modelCard = h(
        'div',
        { className: 'sl-env-section' },
        h('div', { className: 'sl-subtitle' }, '模型文件夹位置与自动接入'),
        h(
          'div',
          { className: 'sl-desc' },
          '指定模型所在文件夹后自动扫描其中匹配引擎配置且文件齐全的受支持模型，并自动注册到引擎。扫描只读取配置与文件名，不加载模型、不运行引擎；注册不会启动进程。',
        ),
        h(
          'div',
          { className: 'sl-env-path' },
          h('input', {
            className: 'sl-input sl-env-input',
            type: 'text',
            value: modelDir,
            placeholder: '例如 D:\\AI\\models',
            'aria-label': '模型文件夹位置',
            disabled: running,
            onChange: (event) => setModelDir(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                lastModelScanRef.current = ''
                void scanModelsNow(modelDir)
              }
            },
          }),
          h(
            'button',
            {
              className: 'sl-btn',
              type: 'button',
              disabled: running || modelScanning,
              onClick: () => {
                lastModelScanRef.current = ''
                void scanModelsNow(modelDir)
              },
            },
            modelScanning ? '扫描中…' : '扫描模型',
          ),
        ),
        h(
          'div',
          { className: 'sl-hint' },
          '修改路径后约 0.7 秒自动扫描；可用模型会自动接入，并出现在下方「当前模型」栏中，可分别配置参数。',
        ),
        modelScanning ? h('div', { className: 'sl-banner' }, '正在扫描模型…') : null,
        modelError === '' ? null : h('div', { className: 'sl-banner sl-banner-error' }, modelError),
        modelScan === null
          ? null
          : h(
              'div',
              { className: 'sl-env-section' },
              h(
                'div',
                { className: 'sl-subtitle' },
                `扫描结果：匹配 ${matchedModels.length} 个模型`,
                h('span', { className: 'sl-count' }, `可接入 ${usableModels.length} 个`),
              ),
              h(
                'div',
                { className: 'sl-desc' },
                matchedModels.length === 0
                  ? '没有在该文件夹下找到匹配引擎 configs 的受支持模型。请确认文件夹里有所需模型文件，且 STRATA 的 configs 已有对应配置。'
                  : usableModels.length > 0
                    ? `已自动接入 ${usableModels.length} 个文件齐全的模型；文件不全的模型会列出但不会注册。`
                    : '找到了匹配的模型配置，但文件都不完整，暂时不能接入。',
              ),
              matchedModels.length > 0
                ? h(
                    'div',
                    { className: 'sl-env-list' },
                    matchedModels.map((item, index) => {
                      const profile = (modelScan.profiles ?? []).find(
                        (entry) => entry.configFile === item.configFile,
                      )
                      const registered = profile !== undefined && item.available === true
                      return h(
                        'div',
                        { key: item.configFile ?? `${item.modelName}-${index}`, className: 'sl-env-item' },
                        h('span', {
                          className: `sl-dot ${item.available ? (registered ? 'sl-dot-on' : 'sl-dot-wait') : 'sl-dot-off'}`,
                        }),
                        h(
                          'div',
                          { className: 'sl-env-item-body' },
                          h(
                            'div',
                            { className: 'sl-label' },
                            item.label ?? item.modelName ?? '(未命名模型)',
                            item.family ? h('span', { className: 'sl-count' }, ` ${item.family}`) : null,
                          ),
                          h('div', { className: 'sl-mono sl-hint' }, item.configFile ?? ''),
                          item.available
                            ? h(
                                'div',
                                { className: 'sl-hint' },
                                `导出名: ${item.modelName ?? '—'}${profile?.id ? ` · 档案 id: ${profile.id}` : ''}`,
                              )
                            : h(
                                'div',
                                { className: 'sl-error' },
                                `文件不全，缺少 ${item.missing?.length ?? 0} 项${
                                  Array.isArray(item.missing) && item.missing.length > 0
                                    ? `：${item.missing.join('、')}`
                                    : ''
                                }`,
                              ),
                        ),
                        h(
                          'span',
                          { className: item.available ? 'sl-ok' : 'sl-error' },
                          item.available ? (registered ? '已接入' : '可接入') : '不可用',
                        ),
                      )
                    }),
                  )
                : null,
              unsupportedConfigs.length > 0
                ? h(
                    'div',
                    { className: 'sl-hint' },
                    `另有 ${unsupportedConfigs.length} 个配置未接入（引擎组件不受支持或未安装）：${unsupportedConfigs
                      .map((item) => item.modelName ?? item.configFile)
                      .join('、')}`,
                  )
                : null,
            ),
      )

      return h(
        'div',
        { className: 'sl-card' },
        h('div', { className: 'sl-title' }, '启动环境检查'),
        h(
          'div',
          { className: 'sl-desc' },
          '指定本地 STRATA 引擎文件夹位置后自动扫描必需文件；缺失时可在下方下载官方引擎文件。此功能不会启动引擎、也不会加载模型。',
        ),
        h(
          'div',
          { className: 'sl-env-path' },
          h('input', {
            className: 'sl-input sl-env-input',
            type: 'text',
            value: root,
            placeholder: '例如 D:\\AI\\strata（已存在的文件夹，可以是空文件夹）',
            'aria-label': 'STRATA 引擎文件夹位置',
            disabled: running,
            onChange: (event) => setRoot(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                lastScannedRef.current = ''
                void scanNow(root)
              }
            },
          }),
          h(
            'button',
            {
              className: 'sl-btn',
              type: 'button',
              disabled: running || scanning,
              onClick: () => {
                lastScannedRef.current = ''
                void scanNow(root)
              },
            },
            scanning ? '扫描中…' : '扫描引擎文件',
          ),
        ),
        h(
          'div',
          { className: 'sl-hint' },
          '修改路径后约 0.7 秒自动扫描；扫描结果会同步写入插件的安装根目录设置。',
        ),
        scanning ? h('div', { className: 'sl-banner' }, '正在扫描引擎文件…') : null,
        scanError === '' ? null : h('div', { className: 'sl-banner sl-banner-error' }, scanError),
        scanCard,
        modelCard,
        downloadCard,
      )
    }

    const inject = ['slots', 'configForms']

    function apply(ctx) {
      ctx.effect(() => {
        const forms = ctx.configForms
        if (forms === undefined || typeof forms.get !== 'function') return () => {}
        const form = forms.get(NAMESPACE)
        if (form === undefined) return () => {}

        const off = forms.whileServed([NAMESPACE], () => {
          const offSettings = ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              { name: 'settings.section', id: NAMESPACE, order: 41, label: '本机 STRATA' },
              () => h(SettingsPage, { form }),
            ),
          )
          return () => {
            if (typeof offSettings === 'function') offSettings()
          }
        })
        return () => {
          if (typeof off === 'function') off()
        }
      }, 'dsh-strata-local: settings pages')
    }

    return { name: 'dsh-strata-local', inject, apply }
  },
})

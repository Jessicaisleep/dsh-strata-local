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
.sm-library{container-type:inline-size;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.sm-heading,.sm-model,.sm-actions,.sm-storage,.sm-dialog>header,.sm-dialog>footer{display:flex;align-items:center;gap:12px}
.sm-heading{margin-bottom:12px;flex-wrap:wrap;font-size:15px}.sm-heading small,.sm-library small{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.sm-models{border:1px solid var(--dsw-alias-border-l2);border-radius:15px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.sm-model{padding:17px 16px;flex-wrap:wrap;gap:12px}.sm-model+.sm-model{border-top:1px solid var(--dsw-alias-border-l2)}.sm-model:hover{background:var(--dsw-alias-interactive-bg-hover)}
.sm-mark{width:40px;height:40px;display:grid;place-items:center;flex:none;color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;font-weight:700}
.sm-summary{flex:1;min-width:150px;line-height:1.65;font-size:15px}.sm-summary code{font-size:11px;color:var(--dsw-alias-label-secondary);margin-inline-start:9px;white-space:normal}.sm-summary small{display:block}
.sm-actions{gap:5px;flex-wrap:wrap}.sm-action{display:inline-flex;align-items:center;justify-content:center;gap:7px;color:inherit;background:transparent;cursor:pointer;min-height:36px;border:0;border-radius:9px;font:inherit;font-size:13px;padding:7px 11px}.sm-action:disabled{opacity:.48;cursor:not-allowed}.sm-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.sm-storage{margin:16px 4px;font-size:13px;line-height:1.7}.sm-storage small{display:block}.sm-details{border-top:1px solid var(--dsw-alias-border-l2);padding-top:12px}.sm-details>summary{cursor:pointer;font-size:14px;padding:6px 0}.sm-details[open]>summary{margin-bottom:10px}
.sm-dialog{width:min(740px,94vw);max-width:94vw;max-height:90dvh;box-sizing:border-box;padding:0;margin:auto;border-radius:20px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);font:inherit;overflow:hidden}.sm-dialog[open]{display:flex;flex-direction:column}.sm-dialog::backdrop{background:rgba(15,22,38,.31);backdrop-filter:blur(3px)}
.sm-dialog>header,.sm-dialog>footer{padding:16px 22px;flex:none;flex-wrap:wrap}.sm-dialog>header{border-bottom:1px solid var(--dsw-alias-border-l2);font-size:17px;font-weight:600}.sm-dialog>footer{border-top:1px solid var(--dsw-alias-border-l2);justify-content:flex-end}.sm-content{overflow:auto;overscroll-behavior:contain;padding:20px 22px;min-height:0;overflow-wrap:anywhere}
@container (max-width:560px){.sm-actions{width:100%;justify-content:flex-end}.sm-model{padding:12px;gap:8px}.sm-summary{font-size:14px}.sm-summary code{display:block;margin:0}.sm-action{padding:6px 8px}}
@media(max-width:560px){.sm-content,.sm-dialog>header,.sm-dialog>footer{padding:12px}.sm-dialog{border-radius:14px}.sl-page .sl-row{flex-wrap:wrap;gap:8px}.sl-page .sl-control,.sl-page input{max-width:100%}}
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

    /** Native Strata instances are separate from the plugin's launch profiles. */
    function glyph(name, size=17) {
      const paths = {
        settings:'M3 7h5m4 0h9M3 17h10m4 0h4M8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m5 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
        bench:'M4 20v-6m5 6V8m5 12V4m5 16V10', load:'M6 4l13 8-13 8Z', unload:'M5 5h14v14H5z',
        switch:'M3 7h17l-4-4M21 17H4l4 4', storage:'M5 5h14l3 10v4H2v-4zM2 14h20M6 17h3',
        close:'M6 6l12 12M6 18L18 6',refresh:'M20 10a8 8 0 1 0-2 8M20 4v6h-6',
        meta:'M12 12C8 5 6 4 4 7S1 18 5 18C10 18 14 2 18 6S24 18 19 18Q16 18 12 12',
        qwen:'M2 13l5-9h5l-5 9zm7 2 5-9h5l3 5h-5l-5 9zm-6 0h4l3 5H6z',
      }
      return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:name==='qwen'?'currentColor':'none',stroke:'currentColor',strokeWidth:name==='meta'?2.6:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:paths[name]}))
    }
    function ModelDialog({title,onClose,footer,children}) {
      const ref=React.useRef(null), uid=React.useId()
      React.useEffect(()=>{const el=ref.current;el.showModal();return ()=>el.close()},[])
      return h('dialog',{ref,className:'sm-dialog','aria-labelledby':uid,onCancel:e=>{e.preventDefault();onClose?.()},onKeyDown:e=>e.stopPropagation()},
        h('header',null,h('div',{id:uid,style:{flex:1,minWidth:0,overflowWrap:'anywhere'}},title),h('button',{type:'button',className:'sm-action','aria-label':'关闭',disabled:!onClose,onClick:onClose},glyph('close',21))),
        h('div',{className:'sm-content'},children),footer&&h('footer',null,footer))
    }
    function ModelSettings({model, close, load, refresh, hardware}) {
      const [data, setData] = React.useState(null)
      const [draft, setDraft] = React.useState({})
      const [busy, setBusy] = React.useState('read')
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [tab, setTab] = React.useState('basic')
      const [query, setQuery] = React.useState('')
      const [confirm, setConfirm] = React.useState('')
      const seq = React.useRef(0)
      const fields = data?.fields || []
      const hw = data?.hardware
      const gb = n => Number.isFinite(n) ? `${n} GB` : ''
      if (hw) hardware = {gpu:hw.gpu || hardware?.gpu,ram:gb(hw.ramGB) || hardware?.ram,vram:gb(hw.vramGB) || hardware?.vram,freeRam:gb(hw.availableGB) || hardware?.freeRam}
      const value = f => Object.prototype.hasOwnProperty.call(draft, f.key) ? draft[f.key] : (f.value ?? null)
      const changed = fields.filter(f => value(f) !== (f.value ?? null))
      const changes = Object.fromEntries(changed.map(f => [f.key, value(f)]))
      const dirty = changed.length > 0
      const invalid = changed.find(f => {
        const n = value(f)
        return (f.required && n == null) || (f.type === 'number' && n !== null && (!Number.isFinite(n) || (f.min != null && n < f.min) || (f.max != null && n > f.max) || (f.step > 0 && Math.abs((n - (f.min ?? 0)) / f.step - Math.round((n - (f.min ?? 0)) / f.step)) > 1e-7)))
      })
      async function startLoad() {
        setBusy('load'); setError('')
        try { await load() } catch (e) { setError(e.message || '加载失败') }
        finally { setBusy('') }
      }
      async function request(action, thenLoad = false) {
        const ticket = ++seq.current
        setError(''); setNotice(''); setConfirm(''); setBusy(action)
        try {
          const payload = {id:model.id, action, ...(action === 'save' ? {expected:data.revision, changes} : {})}
          const {ok, body} = await api('/manager/settings', {method:'POST', body:JSON.stringify(payload)}, 30000)
          if (ticket !== seq.current) return
          if (!ok) throw new Error(body?.error || body?.message || '无法访问 Strata 设置')
          if (body?.id !== model.id || !Array.isArray(body.fields) || !body.revision) throw new Error('未收到对应模型的设置，请重新读取。')
          setData(body); setDraft({})
          setNotice(body.message || (action === 'save' ? '已保存设置。' : ''))
          if (action === 'save') {
            await refresh()
            if (thenLoad && ticket === seq.current) await startLoad()
          }
        } catch (e) { if (ticket === seq.current) setError(e.message || '操作失败') }
        finally { if (ticket === seq.current) setBusy('') }
      }
      React.useEffect(() => {
        setData(null); setDraft({}); setTab('basic'); setQuery(''); request('read')
        return () => { seq.current++ }
      }, [model.id])
      function change(key, next) {
        setDraft(prev => ({...prev, [key]:next})); setNotice(''); setConfirm('')
      }
      function button(label, click, disabled = false, primary = false, extra = {}) {
        return h('button', {type:'button', className:'sl-btn' + (primary ? ' sl-btn-primary' : ''), onClick:click, disabled:!!busy || !!disabled, ...extra}, label)
      }
      function leave(intent) {
        if (busy && busy !== 'read') return
        if (dirty) return setConfirm(intent)
        if (intent === 'close') close(); else request('read')
      }
      const expert = tab !== 'basic'
      const basic = fields.filter(f => f.basic)
      const labels = {run:'运行设置',engine:'引擎设置',json:'JSON 预览'}
      const visible = expert ? fields.filter(f => f.section === tab && [f.label, f.key, f.group, f.description].join(' ').toLowerCase().includes(query.trim().toLowerCase())) : basic
      function control(f) {
        const current = value(f)
        const fallback = f.options?.find(o => o.value === f.default)?.label ?? (typeof f.default === 'boolean' ? (f.default ? '开启' : '关闭') : f.default)
        const hint = fallback == null || fallback === '' ? '默认' : `默认（${fallback}）`
        const props = {'aria-label':f.label || f.key, disabled:!!busy}
        if (f.type === 'select' || f.type === 'boolean') {
          const list = (f.options?.length ? f.options : f.type === 'boolean' ? [{label:'开启',value:true},{label:'关闭',value:false}] : []).filter(o => o.value != null)
          if (current != null && !list.some(o => o.value === current)) list.push({label:`当前：${current}`,value:current})
          return h('select',{...props, value:String(list.findIndex(o => o.value === current)), onChange:e => change(f.key, list[Number(e.target.value)]?.value ?? null)},
            !f.required && h('option',{value:'-1'},hint), list.map((o,i) => h('option',{key:i,value:String(i)},o.label || String(o.value))))
        }
        const number = f.type === 'number'
        return h('input',{...props,type:number ? 'number' : 'text', min:f.min,max:f.max,step:number ? f.step || 'any' : undefined, placeholder:hint, value:current ?? '',
          onChange:e => change(f.key, e.target.value === '' ? null : number ? e.target.valueAsNumber : e.target.value)})
      }
      function field(f) {
        return h('label',{key:f.key,className:'sms-field'},
          h('span',null, h('strong',null,f.label || f.key), changed.includes(f) && ' · 未保存',
            f.description && h('small',null,f.description),expert && h('small',null,f.key),
            f.type === 'number' && (f.min != null || f.max != null) && h('small',null,`范围：${f.min ?? '不限'} 至 ${f.max ?? '不限'}${f.step ? '，步长 ' + f.step : ''}`)), control(f))
      }
      const footer = h('div',{className:'sms-footer'},
        error && h('div',{role:'alert',className:'sl-warn'},error),
        invalid && h('div',{role:'alert',className:'sl-warn'},`请检查「${invalid.label || invalid.key}」的范围和步长。`),
        h('div',{role:'status'},busy ? (busy === 'load' ? '正在加载模型…' : busy === 'save' ? '正在保存…' : '正在读取模型设置…') : dirty ? `已修改 ${changed.length} 项（含其他选项卡）` : notice),
        confirm ? h('div',{className:'sms-actions'},'放弃本次未保存的修改？',button('继续编辑',()=>setConfirm('')),button(confirm === 'close' ? '放弃并关闭' : '放弃并重新读取',()=>confirm === 'close' ? close() : request('read'))) :
        h('div',{className:'sms-actions'},
          error && button('重新读取',()=>leave('read')),
          data && button('恢复已保存内容',()=>{ setDraft({}); setNotice('') },!dirty),
          data && button('保存设置',()=>request('save'),!dirty || invalid,model.running || !!model.disabled),
          data && !model.running && button(dirty ? '保存并加载' : '加载',()=>dirty ? request('save',true) : startLoad(),invalid || model.disabled,true,{title:model.disabled || undefined})))
      return h(ModelDialog,{title:model.title || model.name || model.id,onClose:()=>leave('close'),footer},
        h('style',null,`
.sms-panel,.sms-footer{display:grid;gap:12px;width:100%;min-width:0;overflow-wrap:anywhere;font-size:14px;line-height:1.55;container-type:inline-size}
.sms-footer{font-size:13px;gap:6px}.sms-actions,.sms-line{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}.sms-line{justify-content:space-between}
.sms-panel small{display:block;color:var(--dsw-alias-label-secondary);font-size:13px;margin-top:4px}.sms-panel h4{margin:10px 0 0;font-size:15px}
.sms-panel input,.sms-panel select,.sms-panel textarea,.sms-version{box-sizing:border-box;min-width:0;width:100%;padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit}.sms-panel textarea{font:13px/1.6 monospace;resize:vertical}
.sms-tabs,.sms-basic{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr))}.sms-tabs{padding:5px;border-radius:12px;background:var(--dsw-alias-bg-layer-3);grid-template-columns:repeat(3,1fr);gap:4px}.sms-tabs button{padding:8px 4px}.sms-tabs button[aria-pressed=false]{background:transparent;border-color:transparent}.sms-tabs button[aria-pressed=true]{font-weight:650;box-shadow:0 1px 4px #0001}
.sms-field{display:grid;gap:10px;align-items:center;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2);grid-template-columns:minmax(0,1fr) 36%}.sms-basic .sms-field{grid-template-columns:minmax(0,1fr);align-content:space-between;border:0;padding:0}.sms-basic select{align-self:end}.sms-hardware{margin-top:12px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:8px}
@container (max-width:480px){.sms-field{grid-template-columns:minmax(0,1fr)}.sms-tabs{grid-template-columns:1fr}}
`),
        h('div',{className:'sms-panel'},
          h('div',{className:'sms-line'},h('strong',null,model.running ? '运行中 · 更改后可能需要重新加载' : '版本'),button(expert ? '关闭专家模式' : '专家模式',()=>{setTab(expert ? 'basic' : 'run');setQuery('')},!data)),
          h('div',{className:'sms-version'},[model.quant || model.id,model.context,model.disk].filter(Boolean).join(' · '),model.detail && h('small',null,model.detail)),
          model.disabled && h('div',{className:'sl-warn'},model.disabled),
          data && (expert ? h(React.Fragment,null,
            h('div',{className:'sms-tabs'},Object.entries(labels).map(([key,name])=>button(name,()=>{setTab(key);setQuery('')},false,false,{key,'aria-pressed':tab===key}))),
            tab === 'json' ? h('textarea',{readOnly:true,rows:15,'aria-label':'当前参数 JSON（只读，null 表示默认）',value:JSON.stringify(Object.fromEntries(fields.map(f=>[f.key,value(f)])),null,2)}) :
            h(React.Fragment,null,h('input',{type:'search',value:query,'aria-label':'搜索参数',placeholder:'搜索参数、说明或字段名…',onChange:e=>setQuery(e.target.value)}),
              !visible.length && h('small',null,query ? '未找到匹配参数。' : '此模型未提供此类设置。'),
              [...new Set(visible.map(f=>f.group || labels[tab]))].map(group=>h('section',{key:group},h('h4',null,group),visible.filter(f=>(f.group || labels[tab])===group).map(field))))) :
            h(React.Fragment,null,h('div',{className:'sms-basic'},basic.length ? basic.map(field) : '此模型未提供普通参数，请查看专家模式。'),
              hardware && h('div',{className:'sms-hardware'},h('h4',null,'这台电脑'),h('small',null,[hardware.gpu,hardware.vram && `${hardware.vram} 显存`,hardware.ram && `${hardware.ram} 内存`].filter(Boolean).join(' · ')),hardware.freeRam && h('p',null,'当前可用内存：',h('strong',null,hardware.freeRam)))))))
    }
    function ModelBenchmark({model,close,hardware={},load,refresh}) {
      const tests=[['conv','对话记录','技术问答 · 最多 1,200 tok'],['struct','结构化 JSON','200 条 JSON 对象 · 最多 2,048 tok'],['prose','散文','长篇散文 · 最多 1,200 tok'],['prefill','预填充','读取约 16K 提示词 · 按上下文调整']]
      const key='dsh:strata:bench:v2:'+model.id
      const [history,save]=React.useState(()=>{try{const a=JSON.parse(localStorage.getItem(key));return Array.isArray(a)?a.filter(r=>r?.rows).slice(0,10):[]}catch{return []}})
      const [report,show]=React.useState(null), [job,setJob]=React.useState(null), [busy,lock]=React.useState(true), [error,warn]=React.useState('')
      const alive=React.useRef(true)
      const running=job?.state==='running'
      async function call(action,jobId){
        const {ok,body}=await api('/manager/benchmark',{method:'POST',body:JSON.stringify({action,id:model.id,jobId})},30000)
        if(!ok||!body?.state) throw new Error(body?.error?.message||body?.error||body?.message||'未取得基准测试状态')
        return body
      }
      function accept(value,initial=false){
        setJob(value)
        if(value.state==='done'&&value.result?.rows){
          const r=value.result
          const next=[r,...history.filter(x=>x.at!==r.at)].slice(0,10)
          save(next)
          try{localStorage.setItem(key,JSON.stringify(next))}catch{warn('浏览器无法保存记录，请及时导出卡片。')}
          if(!initial) show(r)
        } else if(!initial&&value.state==='error') warn(value.error||'测试失败')
        if(!initial&&value.state!=='running') refresh?.()
      }
      React.useEffect(()=>{
        alive.current=true
        let live=true
        call('report').then(v=>{if(live)accept(v,true)}).catch(e=>{if(live)warn(e.message)}).finally(()=>{if(live)lock(false)})
        return ()=>{live=false;alive.current=false}
      },[])
      React.useEffect(()=>{
        if(!running||busy) return
        let live=true
        const timer=setTimeout(()=>call('status',job.jobId).then(v=>{if(live){warn('');accept(v)}}).catch(e=>{if(live)warn(e.message+' · 请重新打开查看任务。')}),1300)
        return ()=>{live=false;clearTimeout(timer)}
      },[job,busy])
      async function act(){
        lock(true);warn('');show(null)
        try{
          if(!running&&!model.running&&!(await load())) return
          if(alive.current) accept(await call(running?'cancel':'start',job?.jobId))
        }catch(e){warn(e.message)}finally{lock(false)}
      }
      const speed=r=>r?.tps>0?`${r.est?'≈ ':''}${r.tps} tok/s`:r?.state==='running'?`${r.pct||0}%`:r?.state==='skipped'||report?'未测得':'—'
      const stamp=r=>new Date(r.at).toLocaleString()
      function exportCard(){
        const c=document.createElement('canvas');c.width=1080;c.height=790
        const ctx=c.getContext('2d');ctx.fillStyle='#152234';ctx.fillRect(0,0,c.width,c.height)
        function text(s,x,y,px,color='#f4f7ff'){ctx.font=`600 ${px}px system-ui`;ctx.fillStyle=color;ctx.fillText(s,x,y,950)}
        text('STRATA   /   DSH     ·     BENCHMARK',60,80,26,'#76d8c5')
        text(report.model||model.name,60,157,50)
        text([report.quant,report.context&&`${report.context} ctx`,report.gpu,report.build].filter(Boolean).join('  ·  '),60,216,25)
        tests.forEach(([id,name],i)=>{text(`0${i+1}    ${name}`,60,320+95*i,33);text(speed(report.rows[id]),610,320+95*i,36,'#76d8c5')})
        text(stamp(report)+'   ·   ≈ 表示估算值',60,726,24,'#b3c4d3')
        const a=document.createElement('a');a.download='Strata-Benchmark.png';a.href=c.toDataURL('image/png');a.click()
      }
      function btn(label,onClick,disabled=false,primary=false){return h('button',{type:'button',className:'sl-btn'+(primary?' sl-btn-primary':''),onClick,disabled},label)}
      const footer=h(React.Fragment,null,report?btn('返回',()=>show(null)):btn('查看上次结果',()=>show(history[0]),running||busy||!history.length),h('span',{style:{flex:1}}),btn(running?'后台运行':'关闭',close,busy),report?btn('导出分享卡片',exportCard,false,true):btn(busy?'请稍候…':running?'停止测试':model.running?'开始测试':'加载并测试',act,busy||(!running&&!!model.disabled),true))
      const chips=report?[report.quant,report.context&&`${report.context} ctx`,report.gpu,report.memory,report.ram]:[model.quant,model.context,hardware?.gpu,hardware?.vram,hardware?.ram]
      return h(ModelDialog,{title:'基准测试',onClose:busy?null:close,footer},
        h('style',null,`.sm-bench{display:grid;gap:18px;font-size:14px;line-height:1.65}.sm-bench section{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:16px}.sm-bench small{display:block;color:var(--dsw-alias-label-secondary);font-size:13px}.sm-bench aside{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(235px,100%),1fr));gap:12px}.sm-bench strong{font-size:18px}.sm-bench em{font-style:normal;font-size:12px;background:var(--dsw-alias-bg-layer-3);border-radius:7px;padding:4px 8px}.sm-bench select{background:var(--dsw-alias-bg-layer-2);color:inherit;max-width:100%}.sm-bench progress{width:100%}`),
        h('div',{className:'sm-bench'},
          h('section',null,h('strong',null,model.title||model.name),'　',h('em',null,report?'历史结果':running?'测试中':model.running?'已加载':'未加载'),h('div',{style:{display:'flex',gap:6,flexWrap:'wrap',marginTop:10}},chips.filter(Boolean).map((v,i)=>h('em',{key:i},String(v))))),
          report?h('label',null,'最近 10 次 · 本浏览器　',h('select',{value:history.indexOf(report),onChange:e=>show(history[Number(e.target.value)])},history.map((r,i)=>h('option',{key:i,value:i},stamp(r))))):h('b',null,'① 加载模型　 →　 ② 运行 4 项测试　 →　 ③ 生成分享卡片'),
          running&&h('div',{'aria-live':'polite'},`测试进度 ${job.progress?.percent||0}%`,h('progress',{max:100,value:job.progress?.percent||0})),
          h('aside',null,tests.map(([id,name,desc],i)=>{
            const row=report?report.rows[id]:job?.progress?.stages?.find(s=>s.id===id)
            return h('section',{key:id},h('small',null,`0${i+1}　${i===3?'预填充':'解码'}`),h('strong',null,name),h('small',null,desc),(report||running)&&h('b',null,speed(row),row?.n?` · ${row.n} tok`:''))
          })),
          h('small',null,report?'≈ 表示估算值。结果来自 Strata 测试，分享卡片由 DSH 生成。':'各项按顺序运行，关闭思考。测试期间请勿切换模型或发送其他请求。'),
          error&&h('div',{role:'alert'},error)))
    }
    function ManagerPanel() {
      const [dialog,open]=React.useState(null)
      const [inventory,updateInventory]=React.useState({})
      const generation=React.useRef(0)
      const details=React.useCallback(async()=>{
        const n=++generation.current
        const result=await api('/manager/inventory',{cache:'no-store'},20000).catch(()=>null)
        if(n===generation.current) updateInventory(result?.ok ? result.body : {})
      },[])
      const [snapshot, setSnapshot] = React.useState(null)
      const [problem, setProblem] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [pending, setPending] = React.useState('')
      const [review, setReview] = React.useState(null)
      const lock = React.useRef(null)

      // Serialise reads and writes. A background read can be superseded by a click;
      // its late response must never overwrite the post-action model state.
      const refresh = React.useCallback(async (manual = false) => {
        if (lock.current && (!manual || lock.current.write)) return
        const token = { read: true }
        lock.current = token
        if (manual) {
          setPending('正在刷新模型列表…')
          setNotice(null)
          setReview(null)
        }
        try {
          const { ok, body, status } = await api('/manager/list', { method: 'GET', cache: 'no-store' }, 30000)
          if (lock.current !== token) return
          if (!ok) throw new Error(body?.error || `HTTP ${status}`)
          if (!Array.isArray(body?.models) || typeof body.revision !== 'string') {
            throw new Error('未收到有效的 Strata 模型列表。')
          }
          setSnapshot({ ...body, checkedAt: new Date().toLocaleTimeString() })
          return body
          if (!body.busy && body.message) setNotice(old => old?.error ? old : null)
          setProblem('')
          setReview(old => old && !body.busy && old.expected === body.revision ? old : null)
        } catch (error) {
          if (lock.current !== token) return
          setProblem(error.message || String(error))
          setReview(null)
          setSnapshot(null)
        } finally {
          if (lock.current === token) {
            lock.current = null
            setPending('')
          }
        }
      }, [])

      React.useEffect(() => {
        void refresh()
        return () => { lock.current = null }
      }, [refresh])
      React.useEffect(() => {
        const update = () => { if (!document.hidden) void refresh() }
        const timer = setInterval(update, snapshot?.busy ? 2000 : 5000)
        window.addEventListener('focus', update)
        document.addEventListener('visibilitychange', update)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', update)
          window.removeEventListener('focus', update)
        }
      }, [refresh, snapshot?.busy])

      const labels = { load: '加载', unload: '卸载', switch: '切换' }
      React.useEffect(()=>{
        void details()
        const timer=setInterval(()=>{if(!document.hidden)void details()},30000)
        return ()=>{clearInterval(timer);generation.current++}
      },[details,snapshot?.revision])
      const models = (snapshot?.models || []).map(m=>({...inventory.models?.find(row=>row.id===m.id),...m}))
      const active = models.filter(m => m.running)
      const busy = Boolean(pending || snapshot?.busy)
      async function act(request, model) {
        if (busy || model.disabled || request.expected !== snapshot?.revision || lock.current?.write) return
        const token = { write: true }
        lock.current = token
        setReview(null)
        setNotice(null)
        setPending(`正在${labels[request.action]} ${model.name}…`)
        try {
          const { ok, body, status } = await api('/manager/act', {
            method: 'POST', body: JSON.stringify(request),
          }, 360000)
          if (lock.current !== token) return
          if (!ok) throw new Error(body?.error || `HTTP ${status}`)
          if (!body?.message) throw new Error('没有收到操作结果，请核对当前运行状态。')
          setNotice({ text: body.message })
        } catch (error) {
          if (lock.current === token) setNotice({ error: true, text: error.message || String(error) })
        } finally {
          if (lock.current === token) {
            lock.current = null
            setPending('正在核对运行状态…')
            await refresh()
          }
        }
      }

      const selected=models.find(m=>m.id===dialog?.id)
      const close=()=>open(null)
      async function loadSelected() {
        const id=dialog.id
        const before=await refresh(true)
        const target=before?.models.find(m=>m.id===id)
        if(!target || before.busy) throw Error('列表变化或正在执行任务，请稍后重试。')
        if(target.running) return true
        if(target.disabled) throw Error(target.disabled)
        const other=before.models.find(m=>m.running)
        if(other&&!window.confirm(`切换前会卸载 ${other.name}，可能中断当前回复。继续吗？`)) return false
        const result=await api('/manager/act',{method:'POST',body:JSON.stringify({id,expected:before.revision,action:other?'switch':'load'})},360000)
        if(!result.ok) throw Error(result.body?.error||'加载请求未成功')
        const until=Date.now()+360000
        while(Date.now()<until){
          await new Promise(resolve=>setTimeout(resolve,1800))
          const now=await refresh(true)
          if(!now) throw Error('未能确认加载状态，请返回列表刷新。')
          if(now.models.some(m=>m.id===id&&m.running)&&!now.busy)return true
          if(!now.busy && /失败|未完成|错误/.test(now.message))throw Error(now.message)
          if(!now.models.some(m=>m.id===id))throw Error('模型已从本地列表移除。')
        }
        throw Error('加载等待超时，请检查本地运行状态。')
      }
      function modelRow(model) {
        const action = model.running ? 'unload' : active.length ? 'switch' : 'load'
        const request = { id: model.id, action, expected: snapshot.revision }
        const confirming = review?.id === model.id && review.action === action
        const target = model.title || model.name || model.id
        const label = labels[action]
        const button=(icon,text,fn,disabled=false)=>h('button',{type:'button',className:'sm-action',title:`${target} · ${text}`,'aria-label':`${text} ${target}`,disabled,onClick:fn},glyph(icon),icon!=='settings'&&text)
        const show=kind=>{setReview(null);open({id:model.id,kind});void details()}
        return h('div',{key:model.id,className:'sm-model'},
          h('div',{className:'sm-mark','aria-hidden':true},['meta','qwen'].includes(model.brand)?glyph(model.brand,27):target.slice(0,2).toUpperCase()),
          h('div',{className:'sm-summary',title:model.id},h('strong',null,target),model.quant&&h('code',null,model.quant),
            h('small',null,model.running&&h('b',{className:'sl-ok'},'● 运行中 · '),[model.context?`${model.context} 上下文`:model.detail,model.disk&&`占用磁盘空间 ${model.disk}`].filter(Boolean).join(' · ')),
            model.disabled&&h('small',{className:'sl-warn'},model.disabled)),
          h('div',{className:'sm-actions'},button('settings','设置',()=>show('settings'),busy),button('bench','基准测试',()=>show('bench')),button(action,label,()=>action==='load'?void act(request,model):setReview(request),busy||!!model.disabled||confirming)),
          confirming && h('div', { className: 'sl-banner', role: 'group', 'aria-label': `确认${label}`,
            onKeyDown: e => { if (e.key === 'Escape') setReview(null) } },
            h('div', { role: 'alert' }, action === 'unload'
              ? `卸载 ${target} 可能中断正在生成的回复，不会删除模型文件。`
              : `切换到 ${target} 会卸载当前模型（${active.map(m => m.name || m.id).join('、')}），可能中断正在生成的回复。`),
            h('div', { className: 'sl-control', style: { marginTop: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'sl-btn', autoFocus: true, onClick: () => setReview(null) }, '取消'),
              h('button', { type: 'button', className: 'sl-btn sl-btn-danger', disabled: busy,
                onClick: () => void act(review, model) }, `确认${label}`),
            ),
          ),
        )
      }

      const progress = pending || (snapshot?.busy ? 'Strata 正在处理模型任务…' : !snapshot && !problem ? '正在读取本地模型…' : '')
      const disk=inventory.storage
      return h('section', { className: 'sm-library', 'aria-label': '本地模型管理' },
        h('div',{className:'sm-heading'},h('strong',null,'已下载'),snapshot&&h('small',null,models.length),
          h('small',{style:{marginLeft:'auto'},title:snapshot?.checkedAt},snapshot&&!busy&&(active.length?`${active.length} 运行中`:models.some(m=>!m.disabled)?'可加载':'')),
          h('button',{type:'button',className:'sm-action',disabled:!!pending,title:'刷新本地模型','aria-label':'刷新本地模型',onClick:()=>{void refresh(true);void details()}},glyph('refresh'))),
        models.length>0&&h('div',{className:'sm-models'},...active.map(modelRow),...models.filter(m=>!m.running).map(modelRow)),
        disk?.path&&h('div',{className:'sm-storage'},glyph('storage',20),h('div',null,['模型文件',disk.used&&`占用磁盘空间 ${disk.used}`,disk.free&&`可用 ${disk.free}`].filter(Boolean).join(' · '),h('small',null,disk.path))),
        progress && h('progress', { 'aria-label': progress, style: { width: '100%', height: 5 } }),
        h('div', { role: 'status', className: snapshot?.error ? 'sl-error' : 'sl-note' }, [progress, snapshot?.message].filter(Boolean).join(' ')),
        notice && h('div', { className: notice.error ? 'sl-error' : 'sl-note', role: notice.error ? 'alert' : 'status' }, notice.text),
        problem && h('div', { role: 'alert', className: 'sl-banner sl-banner-error' }, `无法读取本地模型：${problem}`),
        snapshot && !models.length && !busy && h('div', { className: 'sl-note' }, '没有找到本地模型。请在 Strata 中检查模型目录，再点击刷新。'),
        selected&&h(dialog.kind==='settings'?ModelSettings:ModelBenchmark,{key:dialog.id,model:selected,hardware:inventory.hardware||{},close,load:loadSelected,refresh:()=>{void details();return refresh(true)}}),
        dialog&&!selected&&h(ModelDialog,{title:'模型不可用',onClose:close},problem||'列表已变化，请关闭窗口重新选择模型。'),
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
          setState({ loading: false, unavailable: true })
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
      const canStart = state.manageEngine && !running && !busy && !starting && !managedAlive
      const canStop = !busy && (managedAlive || starting)

      if (state.unavailable) return h('div', { className: 'sl-error' }, `无法获取推理端点状态：${error}`)
      if (!state.manageEngine && !managedAlive) return null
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
        h(ManagerPanel),
        h(StatusCard),
        h('details',{className:'sm-details'},h('summary',null,'模型存储与引擎管理'),h(EnvCheckPanel, { form, onModelsChanged, managed: value.manageEngine === true })),
        h('details',{className:'sm-details'},h('summary',null,'DSH 接入与高级设置'),h('div',{className:'sl-page'},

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
          switchRow('manageEngine', '允许托管引擎', '使用上方本地模型管理时请保持关闭。开启后改用下方的托管引擎档案。'),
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
        h(LlamaPanel, { form }),
        )),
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
          'aria-label': '选择托管引擎档案',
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
          h('div', { className: 'sl-title' }, '托管引擎档案'),
          h('div', { className: 'sl-desc' }, '这里选择要编辑的档案，不代表运行状态。加载或切换请用页面顶部的「本地模型」。'),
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
    function EnvCheckPanel({ form, onModelsChanged, managed }) {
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

      const missingItems = (scan?.items ?? []).filter(item => !item.ok && (item.required || item.key !== 'configs' || managed))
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
              managed && scan.ok && scan.configCount === 0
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
          '修改路径后约 0.7 秒自动扫描；可用模型会出现在下方「托管引擎档案」栏中，可分别配置参数。',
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
            placeholder: '例如 D:\\Strata（已存在的文件夹，可以是空文件夹）',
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

        // This plugin owns the page. The settings mirror can arrive later.
        return ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: NAMESPACE, order: 41, label: '本机 STRATA' },
            () => h(SettingsPage, { form }),
          ),
        )
      }, 'dsh-strata-local: settings pages')
    }

    return { name: 'dsh-strata-local', inject, apply }
  },
})

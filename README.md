# dsh-strata-local

在 DeepSeek Harness 里**启动 / 停止本机 STRATA(Qwen4) 推理引擎**，并把它暴露成一个标准的 LLM provider —— 模型直接出现在 DSH 的模型选择器里，对话、工具调用、推理块全走 DSH 自己的协议。

## 它解决什么问题

本机跑 STRATA（Qwen4-35B-A3B）时，原来的流程是：双击 `启动-XXX.bat` → 开一个黑窗口 → 记住端口 → 在别的客户端里手填 baseURL → 用完手动关窗口。这套流程有三个毛病：

1. 引擎窗口和 DSH 是两个世界，DSH 不知道本地有模型可用；
2. 端口/模型名/上下文长度要人肉记，配错一次就白跑；
3. 关窗口不一定真关干净 —— 引擎是 `python.exe` 拉起的 `strata.exe`，只关 python 会留下 `strata.exe` 占着显存。

这个插件把三件事收进来：**启停交给 DSH**、**模型走 DSH 的 provider 协议**、**参数在设置页里改**。

## 装了之后有什么

| 能力 | 位置 |
| --- | --- |
| 引擎启停 + 实时状态 | 设置 → 本机 STRATA（绿灯/pid/日志尾/一键启停） |
| 启动环境检查 + 官方引擎下载 | 设置 → 本机 STRATA → 引擎状态栏上方（指定目录→自动扫描→缺失项下载） |
| 模型出现在选择器 | 模型选择器里出现 `<providerId>/<模型id>` |
| 参数调整 | 同一页的设置项，热生效不用重启 |
| Agent 工具 | `strata_status` / `strata_start` / `strata_stop` |

## 安装

从 npm 安装：

```powershell
dsh plugin --profile <profile> add dsh-strata-local
```

从 GitHub 安装：

```powershell
dsh plugin --profile <profile> add github:Jessicaisleep/dsh-strata-local
```

本地目录开发安装（profile 会用 `link:` 引用它，改完文件即时生效）：

```powershell
# 在 DSH 里用 plugin_manager install_bundle 指向本目录，或手写进 profile 的 package.json
```

对应的 profile 依赖写法：

```json
"dsh-strata-local": "link:E:/DSHWORK/DSH插件/dsh-strata-local"
```

并把 `dsh-strata-local` 加进 `dsh.profile.bundles`。

## 配置项

设置页把 65 项分成五段（数值来自 `client.js` 的 `count`，改代码记得同步改数，
`E:\TEMP\strata-probe\verify-fields.mjs` 会核对「声明数 = 实际行数」）：

| 段 | 项数 | 生效方式 |
| --- | --- | --- |
| 接入 | 8 | 改完重开模型选择器 |
| 推理参数 | 11 | 每次请求现读，热生效 |
| 引擎托管 | 9 | 启停相关，下一次启停生效 |
| 引擎运行时参数 | 12 | `server.py` 的启动开关，**重启引擎**生效 |
| 引擎参数（`strata-q4-lite.exe`） | 25 | 写进派生配置的 `args`，**重启引擎**生效 |

下表只列「接入」与「推理参数」两段的主干字段。默认值按本机安装位置写好了
（`D:\AI\strata`，端口 `8086`）。换机器只改 `strataRoot`。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关。关掉后不注册 provider、不暴露工具、不托管引擎 |
| `providerId` | `strata` | 路由名；模型显示为 `strata/<模型id>`。**改了要重开选择器** |
| `displayName` | `本机 STRATA` | 选择器里看到的名字 |
| `baseUrl` | `http://127.0.0.1:8086` | OpenAI 兼容根地址 |
| `modelId` | 空 | 留空＝自动取端点上第一个模型 |
| `contextWindow` | `131072` | 声明给宿主的 token 预算 |
| `maxOutput` | `8192` | 单次回复输出上限 |
| `streamIdleTimeoutMs` | `300000` | 流空闲超时，防引擎卡死拖住整轮 |
| `manageEngine` | `true` | 允许插件拉起引擎进程 |
| `autoStart` | `false` | 加载时探测不到就自动拉起 |
| `strataRoot` | `D:\AI\strata` | 含 `_control0177` 与 `configs` 的目录 |
| `configFile` | 空 | 留空＝在 `configs/` 下自动挑（优先 `ud-q4_k_m`） |
| `port` | `8086` | 传给引擎的 `--port` |
| `startupWaitSeconds` | `180` | 等端口就绪的上限 |
| `forceKill` | `true` | 停止时 `taskkill /T /F` 收整棵进程树 |
| `temperature` / `topP` | `0.7` / `1` | 随每次请求带给引擎 |
| `exposeReasoning` | `true` | 把 `reasoning_content` 作为推理块喂给宿主 |
| `disableThinking` | `false` | 发 `chat_template_kwargs.enable_thinking=false` |

## 启动环境检查与引擎下载

在 **「本机 STRATA」** 设置页的「引擎状态」栏上方新增一个同页的 **「启动环境检查」** 栏（不再单独占一个侧栏入口）。使用顺序：

1. 填写本地 STRATA 引擎文件夹（含 `_control0177` 与 `configs` 的安装根；也可以是已存在的空文件夹）。修改路径约 0.7 秒后会自动扫描，按回车或点「扫描引擎文件」立即扫描；扫描结果会写回插件的 `strataRoot` 设置。
2. 页面检查必需文件：安装根、`_control0177` 控制端目录、`strata.py`、`bin/strata.cmd`、内置 Python、`serve/server.py`、`components` 目录，以及配置引用的引擎组件（没有配置时默认检查 `strata-q4-lite`）。扫描通过时显示「引擎文件完整」与「X/Y 项必装通过」；缺项时显示「缺少 N 项」并只列出缺失项（含路径与原因）；`configs/*.json` 作为可选项单独提示（引擎齐全但尚未生成启动配置时不会计为缺失）。
3. 有缺失项时，读取 STRATA 官方签名 feed（Ed25519 校验），列出当前平台可选的引擎包并预选匹配显卡后端的版本；首次安装空目录会先补控制端。点击「下载引擎」后，按官方清单校验大小与 SHA-256，解压、校验 `engine-component.json` 与每个文件的 SHA-256，再安装到 `components/shapes/<shape>/engine/<version>-<platform>-<backend>-<variant>`。

- 只会安装缺失项；已有的 `_control0177` 或引擎目录不覆盖，如果控制端目录存在但不完整，会停止自动重装并提示手动修复。
- 下载安装过程**不启动 STRATA 进程、不加载模型、不占显存**；检查只做本地目录/文件读取。
- 兼容性：会按当前控制端 `VERSION` 过滤 `min_runtime` 高于控制端的引擎包；若已有控制端版本过旧，需要先手动更新控制端。

## 安全边界

设置页的启停按钮与环境检查/下载走的是本插件注册的同源 HTTP 路由（`/strata-local/{status,start,stop}` 与 `/strata-local/env/{info,scan,options,download,download/status}`）：

- 只接受**同源**请求：先看 `Sec-Fetch-Site`，缺了比 `Origin` 与 `Host`，再退一步只允许回环 Host；
- 只认 `GET` 读取、`POST` 动作，其它方法 405；
- 不暴露任何凭据（端点地址、pid、日志尾都不含密钥）。

环境下载路由不从请求体接收 URL，只接受本插件从签名 feed 重新解析出来的包；下载前强制刷新并校验 feed，安装后逐文件校验哈希，避免客户端指定的任意地址或半损坏包进入安装目录。

插件**不会**去停一个不是它启动的引擎。端口上已有服务时会明确拒绝并告诉你模型列表 —— 你自己起的那个进程归你管。

## 已知限制

- 只支持 Windows 的进程树回收（`taskkill /T /F`）。非 Windows 上 `forceKill` 会退化成 `child.kill()`。
- 引擎必须在 `configs/` 下至少有一个 `.json`。纯手写命令行启动的话，把 `manageEngine` 关掉、只当客户端用。
- 环境检查下载只支持官方 feed 提供包的平台，并依赖系统 `tar`（Windows 自带 `tar.exe`）；空目录首次下载只安装控制端与引擎文件，不会自动创建 `configs/*.json`（首次启动 STRATA 时生成，或在主设置页指定配置）。
- 原配置里的 `user_args` 会在每次启动时盖到 `args` 上（`server.py` 的「人手选项优先」策略）。插件写派生配置时会把**自己动过的** flag 从派生副本的 `user_args` 里摘掉，所以你改的项一定生效；但如果你在插件之外手写了别的 `user_args`，它们照旧优先 —— 这是原引擎的既定行为，插件不去动。
- 图片输入走 `attachments` 服务解析成 data URL，单张上限 8 MB。引擎侧是否真支持视觉取决于它自己的 `--vision` 开关。

## 开发

```powershell
node --check index.js
node --check client.js
# 每个 lib/*.js 同理
node --test test/strataEnv.test.mjs
```

本插件只注册一个 `settings.section`（`order: 41`，与 `dsh-dsml-guard` 的 40 错开，避免同序抖动）；环境检查作为「本机 STRATA」页内独立卡片渲染，不再注册第二个侧栏入口。

细节设计说明见 [docs/DETAIL.md](docs/DETAIL.md)。

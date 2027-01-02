# 本机 STRATA · 模型管理器 V1

打开「设置 → 本机 STRATA → 本地模型」。保持旧版「允许托管引擎」关闭。模型来自 Strata 已安装清单，并非所有磁盘上的权重文件。列表前台每 5 秒刷新，任务中每 2 秒刷新，也可手动刷新。模型选择器在原生模式下只展示推理端点实际提供的模型；切换完成后请重新选择会话模型。

- 桌面模式：由 Strata 处理操作。若提示未授权，请先结束正在进行的推理，完全退出 Strata（含托盘），再刷新。
- 独立模式：通过官方 Control 使用本地配置启动独立实例。请保持端口和推理端点一致；不要同时启动其他占用此端口的服务。请勿在任务进行时更改根目录、端口或重启 DSH。
- 切换可能中断推理，若新模型启动失败，需重新加载原模型。卸载不删除权重。多人或外部实例冲突时请到 Strata 处理。

## 原插件设计细节

这份文档记录「为什么这么写」，尤其是那些**看起来可以简化、实际不行**的地方。踩过的坑都标了。

## 一、为什么适配器不继承 `LlmAdapter`

DSH 的 `LlmAdapter` 是个 `abstract class`（`@deepseek-ai/dsh-llm/src/index.ts:190`），理论上 `extends` 最省事。实际上不行：

- `dsh-llm` 只存在于 `app.asar` 内。profile 的 `node_modules/@deepseek-ai/` 下只有 `cosmokit` 和 `schemastery` 两个包。
- 插件常以**符号链接**安装（`link:E:/...`），Node 按真实路径解析 `import.meta.url`，于是 `import` 在 E 盘源码目录里找 `@deepseek-ai/dsh-llm` —— 找不到，整个插件 `ERR_MODULE_NOT_FOUND`，连设置页都不出现。

宿主的适配器判定是**结构类型**：它只读 `providerInfo` / `listModels` / `resolveModel` / `stream` 这几个方法，不检查原型链。所以写成一个普通 class 完全够用。基类里除 `stream` 外的所有方法都有默认实现，我们按需覆盖即可：

| 方法 | 我们的实现 | 不实现会怎样 |
| --- | --- | --- |
| `stream` | 必须 | 宿主抽象方法，缺了直接不可用 |
| `providerInfo` | 返回 `{id, name: displayName}` | 默认 `name = provider`，选择器里显示光秃秃的 `strata` |
| `listModels` | 探测 `/v1/models` | 默认返回 `[]` → **选择器里没有模型，等于没接** |
| `resolveModel` | 返回 `context.contextWindow` | 默认不给上下文窗口，宿主按兜底值做预算 |

`providerRetryPolicy` 故意不实现：本地端点没有限流，重试策略交给宿主默认。真要实现必须**扁平**返回 `{mode:'normal', maxRetries, retryableCodes, initialDelayMs, maxDelayMs, jitterRatio}` —— 宿主的退避调度器读顶层 delay 字段，把 delay 嵌在 `backoff` 下面会让每个调度延迟变成 `NaN`，然后 durable session log 拒收这条记录，一个可恢复的瞬时故障就变成中止的回合。

## 二、SSE 翻译里三个必须守住的顺序

```
block-start(index, blockType)
  ├─ text-delta / reasoning-delta / tool-call-delta …   ← 增量
  └─ block-end(index, block)                            ← 收尾，带完整内容
usage(usage)                                            ← 必须在 finish 之前
finish(reason)                                          ← 之后什么都不许发
```

三条硬规则：

1. **`usage` 早于 `finish`**。反了的话宿主会把这次调用的 token 记到下一轮账上。
2. **`block-end` 的 `index` 必须和 `block-start` 对上**。宿主按 index 拼装 assistant 消息；错位会导致工具调用丢失或正文被覆盖。
3. **`tool-call-delta` 里的 `name` 未知名时整字段省略**。宿主用 lossless-JSON 快照校验，传 `undefined` 会被拒收。所以代码里是 `if (block.name !== '') payload.name = block.name`，而不是 `name: block.name ?? undefined`。

空文本块**不发** `block-end`：宿主会把空块当内容渲染出一个空气泡。但 tool-call 块**无条件**发（哪怕 `arguments` 是空串），否则工具调用会永久挂在「进行中」。

## 三、`TokenUsage.inputTokens` 是互斥计数

```js
inputTokens: Math.max(0, (prompt ?? 0) - cached),
cacheReadTokens: cached,   // 仅当 cached > 0
```

宿主拿 `cacheReadTokens / (inputTokens + cacheReadTokens)` 算缓存命中率。如果偷懒把 `prompt_tokens` 整个填进 `inputTokens`，命中率会恒为 0；反过来如果两者都填全量，命中率会超过 100%。

## 四、消息投影的两个坑

**坑一：tool 结果带图。** OpenAI 的 `role:'tool'` 消息**不能**带图片。宿主自己的适配器做法是拆成两条：先发 `{role:'tool', tool_call_id, content}`，再发一条 `{role:'user', content:[{type:'text', text:'The result of tool call X is N image(s), attached below.'}, ...images]}`。我们的 `projectMessage` 照做。

**坑二：callId 有两个位置。** 宿主的 `ToolResultMessage` 同时有 `source.callId` 和顶层 `toolCallId`。用 `source.callId` 更保险 —— 顶层字段在某些路径上是可选的。代码里是 `message?.source?.callId ?? message?.toolCallId ?? ''`。

**坑三（防御性）：完全空白的 assistant 消息要丢弃。** 一条既无正文又无 `tool_calls` 的 `{role:'assistant', content:''}` 会让引擎返回 400。

## 五、引擎托管的三个决定

### 5.1 为什么用 `spawn` 而不是 `start`

官方 `启动-XXX.bat` 用的是 `start`（新开窗口）。那样起的进程**不是**我们的子进程，插件关掉之后它还活着，而且拿不到 pid 就没法精确停止。

用 `spawn` + `windowsHide: true` 换来三件事：拿到 `child.pid`、能监听 `exit`、能在插件卸载时回收。代价是看不到引擎自己的控制台输出 —— 所以把 stdout/stderr 逐行收进 `tail`（保留 200 行），面板和工具都能看到。

### 5.2 为什么停止要用 `taskkill /T /F`

引擎的进程树是：

```
python.exe  (serve/server.py，我们 spawn 的就是它)
  └─ strata.exe  (真正的推理引擎，占着 12+ GB 显存)
```

只 `child.kill()` 只杀 python，`strata.exe` 会变成孤儿继续占着显存 —— 表现就是「明明关了服务，显存还是满的，再启动就 OOM」。所以默认走 `taskkill /PID <pid> /T /F`，`/T` 就是收整棵树。

### 5.3 为什么拒绝重复启动

端口是独占资源。用户可能已经双击了 bat、或者上一次启动的进程还活着。这时候再 spawn 一个只会得到「端口被占用」的报错，而且会留下一个半死的 python 进程。

`start()` 的第一步就是 `probeModels(config.baseUrl)`：**端点有响应就明确拒绝**，并把现有模型列表告诉用户。这比盲目 spawn 友好得多。

同理 `stop()` 只停**我们托管的**那一个（`this.child`）。用户在别处起的引擎归用户管，插件不碰。

## 六、设置页的三处约束

### 6.1 落点必须是 `settings.section`

0.2.2-rc.5 起官方客户端**不再声明** `settings.plugin.item`，第三方插件注册到那里的行根本不会渲染（静默消失）。现存可用的落点是 `settings.section`（整页）和 `settings.general.item`（通用页单行）。这里十几个字段，必须整页。

`order: 41` 是刻意避开 `dsh-dsml-guard` 的 `order: 40` —— 同序时两个 section 的相对位置不确定，用户会觉得「有时候在上面有时候在下面」。

### 6.2 写入只能碰 `.volatile()` 字段

`ctx.configForms.get(ns)` 拿到的 `ConfigFormController` **只有** `getSnapshot()` / `subscribe()` / `set(field, next)` 三个方法 —— 没有 React 绑定，也没有 `write()`。底层走 `remote.settings.mutate(ns, ops, revision)`，只有宿主 `Config` 里标了 `.volatile()` 的字段写得进去，改完不重启插件（宿主发 `loader/volatile-update`，主进程重建配置快照）。

`snapshot.status !== 'ready' || snapshot.writable === false` 时整页置灰 —— 这是宿主还没加载完或这个 ns 不可写，硬写会得到一个静默失败。

### 6.3 schemastery 可能解析不到

插件是符号链接时，`import.meta.url` 落在 E 盘，往上找不到 `@deepseek-ai/schemastery`。`lib/config.js` 的探测顺序是：

1. `createRequire(import.meta.url)('@deepseek-ai/schemastery')`
2. 遍历 `join(process.env.DSH_HOME, 'profiles')` 下每个 profile，用 `<profile>/node_modules/_probe.js` 作基准再 `require`
3. 都失败 → `z = undefined` → `Config = undefined`

第 3 种情况下宿主会跳过设置页表单（不报错），但 patch 里写的值照样能用 —— `resolveConfig` 有完整的兜底默认值。

## 七、`Config` 必须挂在 default 导出

宿主 Loader 的 unwrapExports 是：

```js
exports = exports.default ?? exports
```

有 `default` 时命名导出**全部被丢弃**。所以只写 `export const Config` 的话，宿主拿到的 `plugin.Config` 是 `undefined`，设置页命名空间永远不注册 —— 静默，不报错，最难排查的一类。

正确写法：

```js
export default { apply, inject, name, Config }
```

（命名导出可以同时保留，方便单元测试 import，但不要指望宿主读它。）

## 八、`inject` 的取舍

```js
export const inject = ['llm']          // 必需
ctx.inject(['tools'], ...)             // 可选注入
ctx.get('webServer')                   // 可选服务
```

- `llm` 是必需的：没有它整个插件没有意义。
- `tools` 用 `ctx.inject` 现注入而不是写进 `inject`：宿主在有些组合里不带 tools（比如纯脚本模式），写进 `inject` 会让插件在那里**起不来**。现注入则是「有就挂、没有就跳过」。
- `webServer` 用 `ctx.get()`：同样理由，而且它是可选服务（`access.optional` + `requiresUndefinedCheck: true`）。

## 九、`/strata-local/*` 路由的同源校验

设置页是浏览器端，拿不到主进程的工具注册表，所以启停必须走 HTTP。这就引入了一个新攻击面：别处的网页可以用 `no-cors` 发 POST 打你的本地端口。

三层递进的校验（`lib/routes.js: sameOrigin`）：

1. 有 `Sec-Fetch-Site` → 只认 `same-origin` 和 `none`（现代浏览器一定会带）；
2. 缺它 → 比 `Origin` 与 `Host` 是否同源；
3. 都没有 → 只允许回环 Host（`127.0.0.1` / `localhost` / `::1`）。

再加「只认 GET 读取、POST 动作」。这两条加起来，外部网页打不进来，本机浏览器正常用。

## 十、参数热更新的粒度

`loader/volatile-update` 到的时候，把 `entryConfig` 重新 `resolveConfig` 一遍，清掉模型缓存。分两种处理：

- **`providerId` 变了** → 必须整条重新注册。route key 是不可变的（`registerAdapter` 的路由表在注册时就固定了），`registration.replace()` 只能换**同一批 key 的子集**，换不了名字。
- **`enabled` 变了** → `registration.replace(routes())`，`routes()` 返回 `[]` 或 `[providerId]`。`replace([])` 是合法的（初始注册才不允许空数组）。

其余字段（温度、超时、端点地址……）改动**不需要**重新注册 —— 适配器每次 `stream` 都现读 `getConfig()`，天然热生效。

## 十一、派生配置必须处理 `user_args`（实测踩坑）

`server.py` 的 `--config` 指向一份 json，`args` 数组原样转发给 `strata-q4-lite.exe`。插件把设置页的「引擎参数」写进 `args`，这是唯一通道 —— `server.py` 自己没有 `--kv` / `--expert-cache` / `--spec` 这类开关。

**但 `args` 不是最终值。** `serve/server.py` 组装命令行时走
`strata_control/user_args.py`：

```python
args = list(cfg["args"])
mine = user_args.capture(cfg)        # 人手的选项
if mine:
    args = user_args.merge(args, mine)   # 同 flag 以 mine 为准，整组替换
```

`merge()` 是「`args` 里凡被 `user_args` 同名的 flag，整组丢掉，换成 `user_args` 的」。`capture()` 则把 `args` 与 `args_written` 的差额也算作「人手改动」。

后果（本机真实踩到）：`configs/strata-qwen4-35b-a3b-ud-q4km.json` 里有
`"user_args": ["--vram-reserve-mib", "512"]`。插件改「显存保留」写进 `args`，
日志也报了「覆盖 --vram-reserve-mib」，启动后引擎却仍用 512 —— 用户根本看不出来。

所以 `buildEngineConfig` 之后多做两件事：

1. `dropUserArgs(userArgs, touched)`：把插件**实际动过**的 flag 从派生副本的
   `user_args` 里摘掉（按 `groups()` 语义整组摘）。派生副本是插件辖下的文件，
   改它不影响用户原配置。`drafting` 也会派生 `--draft`，同样摘。
2. 顺序：`parsed.args_written = parsed.args.slice()` 必须放在**所有**对
   `args` 的改动（含 `engineExtraArgs`）之后。按 `user_args.py` 的约定
   （"Writers that change args call stamp"），派生副本既然是我们写的，就该
   同步这张戳，否则 `capture()` 会把插件自己写的值误判成人手改动。

验证脚本 `E:\TEMP\strata-probe\verify-userargs.mjs` 用本机真实配置跑五个场景，
并把 `capture+merge` 复刻一遍算最终生效值：

| 场景 | 派生 | 最终生效值 |
|---|---|---|
| 全默认 | 否（不写文件，直接用原配置） | `--vram-reserve-mib 512`、`--kv fp16`（原值） |
| `vram-reserve-mib=1024` | 是 | `--vram-reserve-mib 1024` ✅ 不再被 512 盖回 |
| `kv=int8` | 是 | `--kv int8`，`--vram-reserve-mib` 仍是 512（没动就不该动） |
| 多条同时改 | 是 | 四项全生效，`--resident-experts` 被正确删除 |
| `vram-reserve-mib=0` | 是 | `--vram-reserve-mib 0`（0 是合法值，不是哨兵） |

五个场景全部 `original_untouched: true` —— 用户原配置一个字节没动。

## 十二、工具输出必须是 lossless JSON

宿主对 `execute` 的返回值做 `walkJsonValue` 校验（`@deepseek-ai/dsh-util-values`），
**嵌套的 `undefined` 会被判成 `value is not lossless JSON`，整个工具调用直接失败**，
错误长这样：

```
Error: tool "strata_status" returned invalid output: value is not lossless JSON
```

踩过两次：`snapshot()` 未响应分支漏 `model` 键、`inspectInstall()` 的
`configFile` 在找不到配置时返回 `undefined`。

逐字段 `?? null` 太脆（加新字段就会再犯），所以 `lib/tools.js` 在出口统一洗：

- `toLosslessJson()`：递归把 `undefined` → `null`、非有限数字 → `null`、
  `bigint` → 字符串、`function`/`symbol` → `null`、非纯对象（proto 不是
  `Object.prototype`/`null`，如 Date/Error/Map）→ `String(value)`。
- `guard(handler)`：包住每个 `execute`，先 `toLosslessJson`，再 try/catch 把
  抛错转成 `{ok:false,error}` —— 工具永远不会把异常漏给宿主。

`E:\TEMP\strata-probe\verify-lossless.mjs` 六类场景（真实事故数据、NaN/undefined
混合、数组内 undefined、Date/Error/Infinity/BigInt、深层嵌套）实测：洗前能
识别出违规、洗后全部清零且 JSON 往返正常。**测试里「洗前非空」这一步是必要的
—— 它证明校验器没在空转，否则「洗后为空」毫无意义。**

## 十三、启动环境检查与官方引擎下载

新增 `lib/strataEnv.js`（扫描、feed 校验、下载、解压、安装）。前端不另注册
`settings.section`：环境检查作为「本机 STRATA」设置页（`order: 41`）内、位于
「引擎状态」卡片上方的一张独立卡片渲染。所有必需项集中在 `scanEnvironment(root)`：

- 控制端：自动扫描 `_control*`（读取各自 `VERSION`，优先版本号最大者，例如 `_control0187/{strata.py,bin/strata.cmd,python/python.exe,serve/server.py}`）；不再把 `_control0177` 写死；
- 组件：`components/` 与 `configs/*.json` 里 `exe: component:<id>` 引用的引擎
  （无配置时默认 `strata-q4-lite`，即 `components/shapes/q4_lite/engine`）；
- `configs` 是可选项，缺失不影响引擎完整性判定；只用于提示启动配置未生成。

下载安全链：`loadFeed(force=true)` 同时取 `strata-feed.json` 和
`strata-feed.json.sig`，内置公钥
`KjnXZB0T1r3dmBNot8h+c4rTicRtllg1LH9fUlTw4ZY=` / key id
`5d1bc23abbeffd0d` 用 Ed25519 验证原始字节；失败直接拒绝。客户端只传
`selections: { [componentId]: packageKey }`，后端按签名 feed 重新解析 URL，
不做任意 URL 下载。下载时校验 `content-length`、累计字节与 SHA-256；解压前
检查归档成员不存在绝对路径/`..`；解压到安装根下的临时目录，校验
`engine-component.json`（身份/版本/平台/后端/构建号、manifest SHA-256）与
`files[]` 中每个文件的字节数与 SHA-256，全部通过后 `rename` 到最终目录。
已有 `_control*` 或目标引擎目录绝不覆盖；控制端目录存在但不完整时直接
阻止自动重装。安装期间不会 spawn STRATA / 加载模型。

`lib/routes.js` 新增 5 条同源路由：`GET env/info`、`POST env/scan`、
`GET env/options?root=...`、`POST env/download`、`GET env/download/status`。
下载任务一次一个（模块内 `activeJob`），路由立即返回 202，页面每秒轮询
`/env/download/status`；任务完成后自动重新扫描。`client.js` 的环境检查区在修改
路径后 0.7s 自动扫描，扫描成功时把解析后的绝对路径写回 `strataRoot`；缺项时
拉取 `/env/options`，用 `nvidia-smi` 检测到的显卡/驱动预选兼容的 CUDA 包
（无检测时优先已有安装的 backend/variant）。

验证口径：`node --test test/strataEnv.test.mjs`（4 项，离线：Ed25519 签名校验、
空目录扫描缺 7 项、合成 q4_lite 安装扫描通过、路由方法/同源守卫）；另用临时
空目录实跑 `startInstall` 下载官方 0.1.85 控制端（63.9MB）与 q4_lite 0.1.84
cuda13（539.1MB），校验解压/逐文件哈希完成（32s，临时目录已清理），期间
未启动任何引擎进程；`D:\AI\strata` 本机扫描 8/8 通过、无缺失项。

## 十四、多模型档案与模型文件夹扫描

宿主的扁平 `Config` 只能放标量字段，放不下「每个模型各一套 11 项请求参数 + 25 项
引擎参数」。因此插件把多模型表放在数据目录的 `model-profiles.json`
（`lib/modelProfiles.js`），每个 profile 记录 id、label、modelName、configFile、
modelDir、family、available 和 params；`configForProfile` 把 base config 与该
profile 的 params 合并，并把 `profileId` 注入。`buildEngineConfig` 生成的派生配置
文件名带 `profileId`，避免两个模型共用同一基准 config 时互相覆盖。

模型文件夹扫描比较的是 `configs/*.json` 里的路径：收集 `own_gguf_dir`、
`custom_source` 与 `--native-dense-gguf`/`--mmproj`/`--draft-model` 等参数路径，
凡是落在所选 `modelDir` 下且 `exe` 为 `component:strata-q4-lite`（或存在）的配置
都会列出。没有配置的裸 GGUF 不会被自动生成 run config —— 生成 config 属于 STRATA
CLI 的职责。缺少文件的配置会显示 `available=false` 与 `missing[]`；已有档案的参数
在重扫时保持不变。

`GET /models` 返回当前 registry；`POST /models/scan` 扫描并合并候选；
`POST /models/active` 切换当前档案；`POST /models/params` 按字段合并参数。
这些路由只读写 JSON / 检查存在性，不启动引擎、不加载模型、不占显存。请求到达时
`index.js` 的 `prepareRequest` 按请求的 model 找 profile，必要时切换 active 并在
托管模式下重启引擎；切换引擎会停止上一个 profile 的进程。

验证：`node --test` 7/7（`strataEnv.test.mjs` 4 项 + `modelProfiles.test.mjs`
3 项：扫描/注册/参数隔离/切换 active）；实扫 `D:\AI\strata` 的 3 个 config，
匹配到 qwen4 q4_k_m（available）与 q6_k_xl（missing，4 个路径）；jsdom 渲染校验
标题含当前模型名、切换后参数栏标题跟着变、POST active/params 正确，未启动引擎。

## 十五、控制端动态发现与可选 llama-server 接入

STRATA 终端升级后控制端目录名会随版本变化（从 `_control0177` 到
`_control0187`）。插件新增 `lib/controlDir.js`：扫描安装根下所有匹配
`_control*` 的目录，读取其中的 `VERSION`，按版本号排序并取最大者；
`scanEnvironment`、`buildOptions`、安装目标目录与 `EngineHost.inspectInstall`
都改为使用动态控制端目录，旧 root 仍能正常匹配 `_control0177`。

可选 llama-server 接入在 `lib/llamaServer.js`：

- `scanLlamaEnvironment(config)` 只检查 `llama-server.exe`、GGUF 模型与可选草稿
  文件是否存在，不做网络请求、不启动进程、不读模型；
- `buildLlamaArgs(config)` 生成 `-m <model> --host 127.0.0.1 --port <port>
  --alias <alias>`，可选 `--ctx-size`、`-md <draft> --spec-type <type>
  --spec-draft-n-max <n>`，`draftType=none` 时不传草稿参数；
- `LlamaHost` 只管理自己 spawn 的子进程，复用 `probeModels` 等待端口就绪；
  端口上已有外部服务时拒绝重复启动，`stop()` 只停自己启动的进程，Windows 上
  用 `taskkill /T /F` 清理进程树。

`lib/routes.js` 新增 `GET llama/info`、`POST llama/scan`、`GET llama/status`、
`POST llama/start|stop` 五条同源路由；`/strata-local/status|start|stop` 始终
只操作 STRATA 引擎，不受 `llamaEnabled` 影响。`index.js` 的 `models()` 在
`llamaEnabled=true` 时把 llama-server 的模型别名**追加**到 STRATA 模型列表后，
不替换原有模型；`prepareRequest()` 只有收到该别名时才由 STRATA 这一层把这一次
请求转给 llama-server，其余模型仍走 STRATA 引擎。`autoStart` 仍然只负责 STRATA 引擎，
不自动拉起 llama-server。前端 `LlamaPanel` 放在「本机 STRATA」设置页的环境
检查卡片与引擎状态卡之间；`llamaEnabled` 默认 `false`，不勾选时不改变原有
STRATA 引擎行为。

验证口径（2026-12-21）：`npm test` 8/8（原 7 项 + llama 环境检测/参数测试），
`node --check` 全文件通过；真实扫描 `D:\AI\strata` 为 `ok:true, missingCount:0,
controlDirExists:true`；真实默认 llama 配置扫描为 `ok:true, passed:2/2,
serverOk/modelOk/draftOk:true`，全程未启动模型或引擎；jsdom 独立 UI 测试
（React 18 + jsdom 24，临时目录）通过标题/字段/检测/启停调用断言
（`PANEL_TEXT_OK`、`SCAN_CLICK_OK`、`START_STOP_OK`），测试脚本与依赖只存在
临时目录，不进入插件包。

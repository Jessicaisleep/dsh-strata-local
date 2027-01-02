/**
 * STRATA（OpenAI 兼容端点）→ DSH 的 `StreamChunk` 翻译层。
 *
 * 这个文件里有两件事必须严格：
 *
 * 1. **消息投影**：把宿主的 `RequestMessage[]` 投影成 OpenAI chat 消息。
 *    宿主的 system prompt 在 messages[0]（role:'system'，source.kind
 *    'system-prompt'），工具结果的消息形状是 `{role:'tool', source:{kind:'tool',
 *    callId}, toolCallId, content}` —— callId 在两处都有，用 `source.callId`
 *    更保险（顶层字段在部分路径上是可选的）。
 *
 * 2. **块的顺序与闭合**：`usage` 必须早于 `finish`，`finish` 之后什么都不许
 *    再发；每个 block-end 的 index 必须与 block-start 对上。宿主按这个顺序
 *    组装 assistant 消息，顺序错会导致工具调用丢失或正文被覆盖。
 *
 * 故意不 import 宿主包：插件可能被装成符号链接，`@deepseek-ai/dsh-llm`
 * 在 profile 的 node_modules 里根本不存在（它只在 app.asar 内）。宿主对
 * adapter 是**结构类型**（鸭子类型）判定的，只要方法与 `LlmAdapter` 形状
 * 一致即可，不需要真的继承。
 */

/** 归属头：DSH 要求每个 provider 请求都带 UA。 */
const USER_AGENT = 'deepseek-harness (+https://github.com/deepseek-ai/deepseek-harness) dsh-strata-local/0.1'

/** 引擎流里可能装载思考文本的字段名，按优先级。 */
const REASONING_FIELDS = ['reasoning_content', 'reasoning', 'thinking', 'reasoning_text']

/** 引擎收尾的 finish 词 → 宿主的三态。 */
function finishReason(token) {
  if (token === 'tool_calls' || token === 'tool_use' || token === 'function_call') return { kind: 'tool-calls' }
  if (token === 'length' || token === 'max_tokens' || token === 'max_output_tokens' || token === 'incomplete') {
    return { kind: 'max-tokens' }
  }
  return { kind: 'stop' }
}

/**
 * OpenAI usage → 宿主 TokenUsage。
 *
 * 关键点：宿主的 `inputTokens` 是**不含缓存命中**的互斥计数，缓存命中另算
 * `cacheReadTokens`。直接把 prompt_tokens 填进 inputTokens 会让宿主的缓存
 * 命中率统计虚高（它拿 cacheRead/(input+cacheRead) 算的）。
 */
function mapUsage(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  const prompt = number(usage.prompt_tokens ?? usage.input_tokens)
  const completion = number(usage.completion_tokens ?? usage.output_tokens)
  const cached = number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens) ?? 0
  const reasoning = number(usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens)
  if (prompt === undefined && completion === undefined) return undefined
  const out = {
    inputTokens: Math.max(0, (prompt ?? 0) - cached),
    outputTokens: completion ?? 0,
  }
  if (cached > 0) out.cacheReadTokens = cached
  if (reasoning > 0) out.reasoningTokens = reasoning
  out.totalTokens = (prompt ?? 0) + (completion ?? 0)
  return out
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 从 content 块数组里抽出纯文本。 */
function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') text += block.text
  }
  return text
}

/** 提取图片块（宿主的 image 块带 attachment 引用，由 imageResolver 解成本机路径）。 */
function imagesOf(content, resolveImage) {
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (block?.type !== 'image' || block.attachment === undefined) continue
    const url = resolveImage?.(block.attachment)
    if (typeof url === 'string' && url !== '') out.push({ type: 'image_url', image_url: { url } })
  }
  return out
}

/**
 * 一条宿主消息 → OpenAI 消息（可能产出 0 或 2 条：工具结果带图时拆成两条）。
 */
function projectMessage(message, resolveImage) {
  const role = message?.role
  const content = message?.content

  if (role === 'system' || role === 'developer') {
    const text = textOf(content)
    return text === '' ? [] : [{ role: 'system', content: text }]
  }

  if (role === 'user') {
    const text = textOf(content)
    const images = imagesOf(content, resolveImage)
    if (images.length === 0) {
      return text === '' ? [] : [{ role: 'user', content: text }]
    }
    return [{ role: 'user', content: [{ type: 'text', text }, ...images] }]
  }

  if (role === 'assistant') {
    const text = textOf(content)
    const calls = Array.isArray(content)
      ? content.filter((block) => block?.type === 'tool-call').map((block, i) => ({
          id: typeof block.id === 'string' && block.id !== '' ? block.id : `call_${i}`,
          type: 'function',
          function: {
            name: String(block.name ?? ''),
            arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}),
          },
        }))
      : []
    const out = { role: 'assistant', content: text }
    if (calls.length > 0) out.tool_calls = calls
    // 完全空白的 assistant 消息（既无正文也无调用）会让引擎 400，直接丢弃。
    if (text === '' && calls.length === 0) return []
    return [out]
  }

  if (role === 'tool') {
    const callId = message?.source?.callId ?? message?.toolCallId ?? ''
    const text = textOf(content)
    const base = { role: 'tool', tool_call_id: callId, content: text }
    const images = imagesOf(content, resolveImage)
    if (images.length === 0) return [base]
    // OpenAI 协议的 tool 消息不能带图：图另发一条 user 消息（宿主自己的
    // 适配器也是这么做的，见 free-model 的同位置实现）。
    return [base, { role: 'user', content: [{ type: 'text', text: `The result of tool call ${callId} is attached below.` }, ...images] }]
  }

  return []
}

/** 请求体（从宿主 GenerateOptions 投影）。 */
function buildBody(options, config, modelId, stream) {
  const messages = []
  // `options.system` 只有一次性调用方（分类器、摘要器）会填；loop 构建的请求
  // 把 system prompt 放在 messages[0]。两者都要接，否则一次性调用会丢掉指令。
  if (typeof options.system === 'string' && options.system !== '') {
    messages.push({ role: 'system', content: options.system })
  }
  for (const message of options.messages ?? []) messages.push(...projectMessage(message, config.resolveImage))

  const body = {
    model: modelId,
    messages,
    stream,
  }
  if (stream) {
    // 让引擎在最后一帧带 usage；有些实现只在 stream_options 下才回。
    body.stream_options = { include_usage: true }
  }
  const temperature = number(options.temperature) ?? config.temperature
  if (temperature !== undefined) body.temperature = temperature
  if (typeof config.topP === 'number') body.top_p = config.topP

  // 采样参数只在「非默认值」时才发送：引擎对缺省字段有自己的内置默认，
  // 而 0 / 1 这类哨兵值在它的语义里是「关闭」，硬发会把引擎默认值覆盖掉。
  // 每个字段的哨兵值见各自注释。
  const sampling = [
    ['top_k', config.topK, 0],
    ['min_p', config.minP, 0],
    ['presence_penalty', config.presencePenalty, 0],
    ['frequency_penalty', config.frequencyPenalty, 0],
    ['repeat_penalty', config.repeatPenalty, 1],
  ]
  for (const [key, value, sentinel] of sampling) {
    if (typeof value === 'number' && Number.isFinite(value) && value !== sentinel) body[key] = value
  }
  // seed = -1 表示每次随机，不发送；其它值固定种子（可复现）。
  if (typeof config.seed === 'number' && Number.isFinite(config.seed) && config.seed >= 0) {
    body.seed = config.seed
  }
  // 停止串：逗号分隔，逐段去空白、丢空段。
  if (typeof config.stopSequences === 'string' && config.stopSequences !== '') {
    const stops = config.stopSequences
      .split(',')
      .map((piece) => piece.trim())
      .filter((piece) => piece !== '')
    if (stops.length > 0) body.stop = stops
  }

  // 调用方没给上限时按插件配置兜底：解析器会把 maxOutput 当作「该模型能出多少」上报，
  // 但请求里不写的话引擎会用它自己的默认值（可能远超配置），两边口径就分叉了。
  const maxTokens = number(options.maxTokens) ?? number(config.maxOutput)
  if (maxTokens !== undefined) body.max_tokens = maxTokens
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.parameters ?? { type: 'object', properties: {} },
      },
    }))
  }
  if (config.disableThinking) body.chat_template_kwargs = { enable_thinking: false }
  return body
}

class StreamFailure extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// 限制单帧和整轮的字节数，避免异常端点持续喂数据撑满宿主内存。
async function* streamLines(body, armIdle) {
  const decoder = new TextDecoder()
  let buffer = '', bytes = 0
  for await (const piece of body) {
    armIdle()
    bytes += piece.byteLength
    if (bytes > 64 * 1024 * 1024) throw new StreamFailure('STRATA_STREAM_LIMIT', 'STRATA 单次流式响应超过 64 MiB')
    buffer += decoder.decode(piece, { stream: true })
    let start = 0
    while (true) {
      const end = buffer.indexOf('\n', start)
      if ((end < 0 ? buffer.length : end) - start > 1024 * 1024) {
        throw new StreamFailure('STRATA_STREAM_LIMIT', 'STRATA 流式响应单行过长')
      }
      if (end < 0) break
      yield buffer.slice(start, end).trim()
      start = end + 1
    }
    buffer = buffer.slice(start)
  }
  buffer += decoder.decode()
  if (buffer) yield buffer.trim()
}

/**
 * 逐帧翻译 SSE。
 *
 * 每个 tool call 用 `tool_calls[].index` 作累加键：引擎可能在不同帧里只带
 * 增量 arguments（不带 id/name），所以块的 id 要在首帧取到后记住。
 */
function createSink() {
  const chunks = []
  // 首字立即交付。只合并相邻同一块的增量，不跨工具调用或块边界。
  let pending, lastSent = -Infinity
  function flushPending() {
    if (pending) chunks.push(pending)
    pending = undefined
  }
  function emit(chunk) {
    if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta') {
      flushPending()
      chunks.push(chunk)
      lastSent = -Infinity
      return
    }
    if (pending && pending.index !== chunk.index) flushPending()
    if (pending) pending.text += chunk.text
    else pending = chunk
    const now = performance.now()
    if (now - lastSent >= 50 || pending.text.length >= 1024) {
      flushPending()
      lastSent = now
    }
  }
  let nextIndex = 0
  const open = new Map()
  let sawReasoning = false

  function slot(key, kind) {
    const existing = open.get(key)
    if (existing !== undefined) return existing
    if (open.size >= 256) throw new StreamFailure('STRATA_STREAM_LIMIT', 'STRATA 单轮内容块过多')
    const block = {
      index: nextIndex++,
      kind,
      text: '',
      args: '',
      id: kind === 'tool-call' ? `call_${nextIndex}` : '',
      name: '',
    }
    open.set(key, block)
    emit({ type: 'block-start', index: block.index, blockType: kind })
    return block
  }

  return {
    chunks,
    emit,
    sawReasoning: () => sawReasoning,

    text(delta) {
      if (typeof delta !== 'string' || delta === '') return
      const block = slot('text', 'text')
      block.text += delta
      emit({ type: 'text-delta', index: block.index, text: delta })
    },

    reasoning(delta) {
      if (typeof delta !== 'string' || delta === '') return
      sawReasoning = true
      const block = slot('reasoning', 'reasoning')
      block.text += delta
      emit({ type: 'reasoning-delta', index: block.index, text: delta })
    },

    toolCall(call) {
      const key = call.index !== undefined && call.index !== null ? `i:${call.index}` : call.id !== undefined ? `id:${call.id}` : 'i:0'
      const block = slot(key, 'tool-call')
      const id = typeof call.id === 'string' && call.id !== '' ? call.id : block.id
      block.id = id
      const name = call.function?.name
      if (typeof name === 'string' && name !== '' && block.name === '') block.name = name
      const argumentsDelta = call.function?.arguments
      const delta = typeof argumentsDelta === 'string' ? argumentsDelta : ''
      if (delta !== '') block.args += delta
      const payload = {
        type: 'tool-call-delta',
        index: block.index,
        id: block.id,
        argumentsDelta: delta,
      }
      // name 未知时整字段省略 —— 宿主用 lossless JSON 快照校验，undefined 会被拒。
      if (block.name !== '') payload.name = block.name
      emit(payload)
    },

    /** 关闭所有仍打开的块（正文/思考/tool call 都要发 block-end）。 */
    closeAll() {
      for (const block of open.values()) {
        if (block.kind === 'tool-call') {
          emit({
            type: 'block-end',
            index: block.index,
            block: {
              type: 'tool-call',
              id: block.id,
              name: block.name,
              arguments: block.args === '' ? '{}' : block.args,
            },
          })
        } else {
          // 空文本块不发 block-end：宿主会把空块当成内容并渲染一个空气泡。
          if (block.text === '') continue
          emit({
            type: 'block-end',
            index: block.index,
            block: { type: block.kind, text: block.text },
          })
        }
      }
      open.clear()
    },
  }
}

/** 从 delta 对象里挑出思考文本（不同实现叫法不同）。 */
function reasoningOf(delta) {
  for (const field of REASONING_FIELDS) {
    const value = delta?.[field]
    if (typeof value === 'string' && value !== '') return value
  }
  if (Array.isArray(delta?.reasoning_details)) {
    let text = ''
    for (const part of delta.reasoning_details) if (typeof part?.text === 'string') text += part.text
    return text === '' ? undefined : text
  }
  return undefined
}

/**
 * STRATA 适配器。
 *
 * **为什么要把基类的方法一个个实现全**：宿主会直接调
 * `adapter.providerRetryPolicy(...)`、`adapter.imageRequestTarget(...)` 等
 * 方法，不会因为原型链上没有就回退到 `LlmAdapter` 的默认实现（它对这个
 * 方法的调用是裸调用，`undefined is not a function` 直接抛在激活阶段，
 * 表现为 `dsh: warning: 1 entry did not activate — TypeError:
 * adapter.providerRetryPolicy is not a function`）。
 *
 * 所以我们不 `extends LlmAdapter`（`dsh-llm` 只存在于 app.asar 内，符号
 * 链接安装的插件 import 不到它），但要**逐个复刻它的默认返回值**：
 *
 *   providerInfo        → { id, name }
 *   providerRetryPolicy → undefined（用宿主默认策略）
 *   imageRequestPricing → undefined（本地端点没有图片计费）
 *   imageRequestTarget  → 原样透传尺寸与字节预算
 *   listModels          → 必须覆盖（基类返回 [] → 选择器里没有模型）
 *   resolveModel        → 必须覆盖（要给 contextWindow）
 *   prepareCall         → 基类实现是「resolveModel + 绑 stream」
 *   stream              → 唯一真正干活的方法
 */
export class StrataAdapter {
  constructor(deps) {
    this.deps = deps
  }

  providerInfo(provider) {
    return { id: provider, name: this.deps.getConfig().displayName }
  }

  /**
   * 不声明重试策略：基类返回 undefined，宿主用正常默认（有上限的指数退避）。
   *
   * 如果将来要自定义，**必须扁平返回** `{ mode:'normal', maxRetries,
   * retryableCodes, initialDelayMs, maxDelayMs, jitterRatio }` —— 宿主的
   * 退避调度器直接读顶层 delay 字段，把 delay 嵌在 `backoff` 下面会让每个
   * 调度延迟变成 NaN，然后 durable session log 拒收，可恢复的瞬时故障就
   * 变成中止的回合。
   */
  providerRetryPolicy(_provider) {
    return undefined
  }

  /** 本地端点没有按图计费，交给宿主的中性估算。必须同步、不做 I/O。 */
  imageRequestPricing(_provider, _model) {
    return undefined
  }

  /** 不做缩放：原图尺寸与字节预算原样透传（与基类默认一致）。 */
  imageRequestTarget(_provider, _model, image) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    }
  }

  async listModels(provider) {
    const config = this.deps.getConfig()
    const ids = await this.deps.models()
    if (ids === undefined || ids.length === 0) {
      return []
    }
    return ids.map((id) => ({
      provider,
      id,
      name: id,
      description: `本地 STRATA 端点 ${config.baseUrl}`,
      inputModalities: ['text'],
    }))
  }

  async resolveModel(provider, model) {
    const config = this.deps.getConfig()
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: config.contextWindow },
      defaultMaxTokens: config.maxOutput,
    }
  }

  /**
   * 基类的实现就是「先 resolveModel，再把 stream 绑到这一代实例上」。
   *
   * 动态适配器必须覆盖它，好让「设置页在解析与派发之间改了配置」这件事
   * 不会把一代的能力和另一代的端点混在一起。我们的 `stream` 每次都现读
   * `getConfig()`，本来就不缓存端点，所以这里只需保持基类语义。
   */
  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options, model),
    }
  }

  /** 本轮实际要发给引擎的模型 id（指定值优先，固定值其次，否则用端口上第一个）。 */
  async pickModel(requestedModel) {
    const config = this.deps.getConfig()
    if (typeof requestedModel === 'string' && requestedModel !== '') return requestedModel
    if (config.modelId !== '') return config.modelId
    const ids = await this.deps.models()
    if (ids !== undefined && ids.length > 0) return ids[0]
    throw new Error('未发现可用模型，请在设置 → 本机 STRATA 加载模型。')
  }

  async *stream(options, requestedModel) {
    if (options.signal?.aborted) return
    let prepared
    let baseConfig
    try {
      baseConfig = this.deps.getConfig()
      prepared =
        typeof this.deps.prepareRequest === 'function'
          ? await this.deps.prepareRequest(requestedModel, options.signal)
          : undefined
    } catch (error) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `STRATA 模型准备失败：${error?.message ?? error}`,
            code: 'STRATA_MODEL_PREPARE',
          },
        },
      }
      return
    }
    if (options.signal?.aborted) return
    if (prepared?.error !== undefined) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: prepared.error.message,
            code: prepared.error.code ?? 'STRATA_MODEL_PREPARE',
          },
        },
      }
      return
    }
    const config =
      prepared?.config !== undefined
        ? { ...prepared.config, resolveImage: baseConfig?.resolveImage ?? prepared.config.resolveImage }
        : baseConfig
    const model =
      prepared?.model !== undefined && prepared.model !== ''
        ? prepared.model
        : await this.pickModel(requestedModel)
    if (options.signal?.aborted) return
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    let idleTimer
    const armIdle = () => {
      if (idleTimer?.refresh) return idleTimer.refresh()
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => controller.abort(), config.streamIdleTimeoutMs)
    }

    try {
      armIdle()
      const response = await fetch(`${config.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify(buildBody(options, config, model, true)),
        signal: controller.signal,
      })

      if (!response.ok || response.body === null) {
        let detail = ''
        if (response.body) {
          for await (const piece of response.body) {
            detail = new TextDecoder().decode(piece.subarray(0, 2048))
            break
          }
        }
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: `STRATA ${response.status} ${response.statusText}${detail === '' ? '' : `: ${detail.slice(0, 500)}`}`,
              code: 'STRATA_HTTP_ERROR',
              status: response.status,
            },
          },
        }
        return
      }

      const sink = createSink()
      let finishToken
      let usage

      const flush = function* () {
        while (sink.chunks.length > 0) yield sink.chunks.shift()
      }

      for await (const raw of streamLines(response.body, armIdle)) {
        if (options.signal?.aborted) return
        if (!raw.startsWith('data:')) continue
        const payload = raw.slice(5).trim()
        if (!payload) continue
        if (payload === '[DONE]') {
          finishToken ??= 'stop'
          break
        }
        let frame
        try {
          frame = JSON.parse(payload)
        } catch {
          throw new StreamFailure('STRATA_STREAM_INCOMPLETE', 'STRATA 流式响应损坏，已停止处理本轮')
        }
        if (frame?.error != null) {
          const message = typeof frame.error.message === 'string' ? frame.error.message : JSON.stringify(frame.error)
          throw new StreamFailure('STRATA_STREAM_ERROR', message.slice(0, 500))
        }
        if (frame?.usage) usage = mapUsage(frame.usage) ?? usage
        for (const choice of frame?.choices ?? []) {
          const delta = choice?.delta ?? choice?.message ?? {}
          const reasoning = reasoningOf(delta)
          if (reasoning !== undefined && config.exposeReasoning) sink.reasoning(reasoning)
          sink.text(delta?.content)
          for (const call of delta?.tool_calls ?? []) sink.toolCall(call)
          if (choice?.finish_reason != null) finishToken = choice.finish_reason
        }
        if (sink.chunks.length) yield* flush()
      }
      if (finishToken === undefined) {
        throw new StreamFailure('STRATA_STREAM_INCOMPLETE', 'STRATA 连接提前关闭，回复不完整')
      }

      sink.closeAll()
      yield* flush()

      if (usage !== undefined) yield { type: 'usage', usage }
      yield { type: 'finish', reason: finishReason(finishToken ?? 'stop') }
    } catch (error) {
      if (options.signal?.aborted) return
      if (error instanceof StreamFailure) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: error.code, message: error.message } } }
        return
      }
      const aborted = controller.signal.aborted && options.signal?.aborted !== true
      yield {
        type: 'finish',
        reason: aborted
          ? {
              kind: 'error',
              failure: {
                message: `STRATA 流式读取空闲超时（${config.streamIdleTimeoutMs}ms 没有新数据）`,
                code: 'LLM_STREAM_IDLE_TIMEOUT',
              },
            }
          : {
              kind: 'error',
              failure: {
                message: `STRATA 请求失败：${error?.message ?? error}`,
                code: 'STRATA_TRANSPORT',
              },
            },
      }
    } finally {
      clearTimeout(idleTimer)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }
}

export { mapUsage, finishReason, projectMessage, buildBody }

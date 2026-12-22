/**
 * dsh-handover — host half.
 *
 * One POST route turns a completed turn into a self-contained brief:
 *
 *   POST /dsh-handover/generate  { sessionId, endSeq?, windowTurns? }
 *     → readSession → digest → tool-less llm.stream call(s) → { prompt, model, stats }
 *
 * Failed attempts are retried under the provider's DSH retry policy (the same
 * policy in-session turns use); a request's timeout covers all attempts and
 * their backoff waits.
 *
 * The plugin never sends that brief anywhere: the client half writes it into a
 * draft of a new blank session. This route is stateless apart from a short-lived
 * success cache and single-flight map, both process-local.
 */

import { CONFIG_DEFAULTS, Config, LIMITS, resolveConfig } from './lib/config.mjs'
import { foldEvents } from './lib/digest.mjs'
import { cleanOutput, missingHeadings, systemPromptFor } from './lib/prompt.mjs'
import { failureFacts, retryDelay } from './lib/retry.mjs'

export { Config }

export const ROUTE_PATH = '/dsh-handover/generate'
export const PRESETS_PATH = '/dsh-handover/presets'

/** Settings namespace of this plugin, as published by the profile composition. */
const NAMESPACE = 'dsh-handover'
/** Field names the save proxy accepts; anything else is rejected before the service call. */
const CONFIG_KEYS = new Set(Object.keys(CONFIG_DEFAULTS))

const SINGLETON = Symbol.for('dsh-handover.host')
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX = 50
const BODY_WAIT_MS = 10_000
const NOT_READY_WARN_MS = 5_000
const MAX_SESSION_ID = 200

/** Register the route once per process; a reload takes over the previous instance. */
export function apply(ctx, config) {
  const previous = globalThis[SINGLETON]
  if (previous !== undefined) {
    try {
      previous.dispose()
    } catch (error) {
      console.warn('[dsh-handover] failed to dispose the previous instance:', error)
    }
  }

  // The schema fields are volatile: Cordis keeps `config` as stable references
  // and the loader writes new values into them on save. Snapshot per request
  // (in `handle`) so a settings edit applies to the next generation without a
  // restart, while a request in flight keeps the values it started with.
  const instance = createInstance(config)
  globalThis[SINGLETON] = instance
  instance.start(ctx)
}

/**
 * Validate the JSON body of a generate request.
 * @param {unknown} value - parsed request body.
 * @returns {{ok: true, sessionId: string, endSeq?: number, windowTurns?: number} | {ok: false, code: string, message: string}}
 */
export function validateGenerateBody(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, code: 'bad-request', message: 'request body must be a JSON object' }
  }

  const sessionId = value.sessionId
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    return { ok: false, code: 'bad-request', message: 'sessionId must be a non-empty string' }
  }
  if (sessionId.length > MAX_SESSION_ID) {
    return { ok: false, code: 'bad-request', message: `sessionId must be at most ${MAX_SESSION_ID} characters` }
  }
  if (/[\u0000-\u001f\u007f]/.test(sessionId)) {
    return { ok: false, code: 'bad-request', message: 'sessionId must not contain control characters' }
  }

  const endSeq = value.endSeq
  if (endSeq !== undefined && !(Number.isInteger(endSeq) && endSeq >= 0)) {
    return { ok: false, code: 'bad-request', message: 'endSeq must be a non-negative integer when present' }
  }

  const windowTurns = value.windowTurns
  const [minTurns, maxTurns] = LIMITS.windowTurns
  if (
    windowTurns !== undefined
    && !(Number.isInteger(windowTurns) && windowTurns >= minTurns && windowTurns <= maxTurns)
  ) {
    return {
      ok: false,
      code: 'bad-request',
      message: `windowTurns must be an integer between ${minTurns} and ${maxTurns} when present`,
    }
  }

  return { ok: true, sessionId: sessionId.trim(), endSeq, windowTurns }
}

/** Keep only display metadata; diagnostics can be long and extra fields are not ours to expose. */
function presetMetadata(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (typeof value.id !== 'string' || value.id.trim() === '') return null
  const preset = { id: value.id }
  if (typeof value.name === 'string' && value.name.trim() !== '') preset.name = value.name
  if (typeof value.description === 'string' && value.description !== '') preset.description = value.description
  if (typeof value.order === 'number' && Number.isFinite(value.order)) preset.order = value.order
  if (typeof value.broken === 'string' && value.broken !== '') preset.broken = value.broken
  return preset
}

/** Read-only roster proxy: the client has no direct route to the Host's agentPresets service. */
async function handlePresets(sctx, req, res) {
  if (req.method !== 'GET') return fail(res, 405, 'method-not-allowed', 'only GET is supported')
  const service = sctx.agentPresets
  if (service === undefined || typeof service.list !== 'function') {
    return fail(res, 503, 'presets-unavailable', 'the agentPresets roster is unavailable')
  }

  let listed
  try {
    listed = await service.list()
    if (!Array.isArray(listed)) throw new TypeError('agentPresets.list() returned a non-array')
  } catch (error) {
    console.warn('[dsh-handover] agent preset listing failed:', error)
    return fail(res, 503, 'presets-unavailable', 'failed to list agent presets')
  }

  const presets = []
  for (const item of listed) {
    const preset = presetMetadata(item)
    if (preset !== null) presets.push(preset)
  }
  return send(res, 200, { ok: true, presets })
}

function createInstance(cfg) {
  let disposed = false
  let routeOffs = []
  let routesAttempted = false
  const controllers = new Set()
  const inflight = new Map()
  const active = new Map()
  const cache = new Map()

  const instance = { cfg, controllers, dispose, start }

  function start(ctx) {
    const warnTimer = setTimeout(() => {
      if (disposed || routesAttempted) return
      console.warn('[dsh-handover] not activated after 5s: requires webServer, sessionQuery, llm, and agentPresets services')
    }, NOT_READY_WARN_MS)

    ctx.inject(['webServer', 'sessionQuery', 'llm', 'agentPresets'], (sctx) => {
      clearTimeout(warnTimer)
      if (disposed) return

      // 依赖消失再出现时 inject 会再次回调：先注销旧路由，避免同一路径注册两遍。
      if (routeOffs.length > 0) unregisterRoute()
      routesAttempted = true
      const routes = [
        {
          path: ROUTE_PATH,
          handler: (req, res) => {
            handle(sctx, cfg, instance, req, res)
          },
        },
        {
          path: PRESETS_PATH,
          handler: (req, res) => {
            handlePresets(sctx, req, res)
          },
        },
      ]
      for (const route of routes) {
        try {
          const off = sctx.webServer.register({
            kind: 'exact',
            path: route.path,
            auth: 'required',
            handler: route.handler,
          })
          if (typeof off === 'function') routeOffs.push(off)
        } catch (error) {
          console.warn('[dsh-handover] route registration failed:', route.path, error)
        }
      }

      if (typeof sctx.effect === 'function') {
        sctx.effect(() => () => {
          unregisterRoute()
        })
      }
    })
  }

  function unregisterRoute() {
    const offs = routeOffs
    routeOffs = []
    for (const off of offs) {
      try {
        off()
      } catch (error) {
        console.warn('[dsh-handover] route disposer failed:', error)
      }
    }
  }

  /**
   * Settings writes proxied through this route: the settings RPC reply can be
   * lost on the way back to the plugin's own component (observed on the desktop
   * build), so the same `settings.mutate` runs here and the result travels back
   * as a plain JSON response instead.
   */
  async function handleSave(sctx, req, res) {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: 'only POST is supported' })
    const settings = sctx.get('settings')
    if (settings === undefined || typeof settings.mutate !== 'function') {
      return sendJson(res, 503, { ok: false, code: 'settings-unavailable', message: 'the settings service is absent' })
    }

    let payload
    try {
      payload = await readJsonBody(req, 256 * 1024, BODY_WAIT_MS)
    } catch (error) {
      return sendJson(res, 400, { ok: false, code: 'bad-request', message: 'failed to read the request body' })
    }

    const ops = payload?.ops
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > CONFIG_KEYS.size) {
      return sendJson(res, 400, { ok: false, code: 'bad-request', message: 'ops must be a non-empty array' })
    }
    for (const op of ops) {
      if (op?.op !== 'set' || !Array.isArray(op.path) || op.path.length !== 1 || !CONFIG_KEYS.has(op.path[0])) {
        return sendJson(res, 400, { ok: false, code: 'bad-request', message: 'unsupported operation' })
      }
    }
    const revision = typeof payload?.expectedRevision === 'number' ? payload.expectedRevision : undefined
    try {
      await settings.mutate(NAMESPACE, ops, revision)
    } catch (error) {
      return sendJson(res, 200, {
        ok: false,
        code: typeof error?.code === 'string' ? error.code : 'mutate-failed',
        message: error instanceof Error ? error.message : String(error),
      })
    }
    return describeInto(settings, res)
  }

  async function handleDescribe(sctx, res) {
    const settings = sctx.get('settings')
    if (settings === undefined || typeof settings.describe !== 'function') {
      return sendJson(res, 503, { ok: false, code: 'settings-unavailable', message: 'the settings service is absent' })
    }
    return describeInto(settings, res)
  }

  /** Report the namespace's current value and revision after a write. */
  async function describeInto(settings, res) {
    try {
      const described = await settings.describe({ redactSecrets: true })
      // DSH 0.3.0-rc.1 的 settings.describe() 直接返回 SettingsDescriptor[]；
      // 0.2.x 返回 { writable, namespaces }。两种形状都兼容。
      const namespaces = Array.isArray(described)
        ? described
        : Array.isArray(described?.namespaces) ? described.namespaces : []
      const view = namespaces.find((item) => item?.ns === NAMESPACE)
      if (view === undefined) return sendJson(res, 200, { ok: true })
      // writable 在 0.3.0 是服务上的 getter，0.2.x 挂在快照上。
      const writable = typeof settings.writable === 'boolean'
        ? settings.writable
        : described?.writable !== false
      return sendJson(res, 200, {
        ok: true,
        revision: view.revision ?? described?.revision,
        value: view.value ?? CONFIG_DEFAULTS,
        writable,
      })
    } catch {
      // The write already succeeded; a describe failure must not read as one.
      return sendJson(res, 200, { ok: true })
    }
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    })
    res.end(body)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    unregisterRoute()
    for (const controller of controllers) {
      try {
        controller.abort()
      } catch {
        // ignore
      }
    }
    controllers.clear()
    inflight.clear()
    active.clear()
    cache.clear()
    if (globalThis[SINGLETON] === instance) delete globalThis[SINGLETON]
  }

  async function handle(sctx, rawConfig, inst, req, res) {
    const url = new URL(req.url ?? '/', 'http://local')
    if (url.pathname === ROUTE_PATH) {
      if (url.searchParams.get('save') === '1') {
        await handleSave(sctx, req, res)
        return
      }
      if (url.searchParams.get('describe') === '1') {
        await handleDescribe(sctx, res)
        return
      }
    }
    if (req.method !== 'POST') {
      return fail(res, 405, 'method-not-allowed', 'only POST is supported')
    }

    // Snapshot the volatile references once: this request sees one consistent
    // configuration even if the user saves the form mid-flight.
    const config = resolveConfig(rawConfig)

    const contentType = String(req.headers?.['content-type'] ?? '')
    if (!/^application\/json\b/i.test(contentType)) {
      return fail(res, 415, 'unsupported-media-type', 'content-type must be application/json')
    }

    let body
    try {
      body = await readJsonBody(req, config.maxBodyBytes, BODY_WAIT_MS)
    } catch (error) {
      if (error instanceof HttpError) return fail(res, error.status, error.code, error.message)
      return fail(res, 400, 'bad-request', 'failed to read the request body')
    }

    const parsed = validateGenerateBody(body)
    if (!parsed.ok) return fail(res, 400, parsed.code, parsed.message)

    let snapshot
    try {
      snapshot = await sctx.sessionQuery.readSession(parsed.sessionId)
    } catch {
      return fail(res, 404, 'session-not-found', 'the session could not be read')
    }

    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    const firstSeq = events[0]?.seq ?? 0
    const lastSeq = events.at(-1)?.seq ?? 0
    const cut = Math.min(parsed.endSeq ?? lastSeq, lastSeq)
    if (events.length === 0 || cut < firstSeq) {
      return fail(res, 400, 'empty-range', 'the requested range contains no events')
    }

    const model = resolveModel(sctx, events, cut)
    if (model === null) {
      return fail(res, 422, 'no-model', 'no model route was recorded in this session and no default selection is available')
    }

    // The client's turn picker overrides the configured default for this call
    // only; everything else (timeout, output cap, draft mode, language) still
    // comes from the snapshotted settings.
    const effective = parsed.windowTurns === undefined
      ? config
      : { ...config, windowTurns: parsed.windowTurns }

    const meta = {
      sessionId: parsed.sessionId,
      cwd: typeof snapshot?.session?.cwd === 'string' ? snapshot.session.cwd : '',
      model: `${model.provider}/${model.model}`,
    }
    const digest = foldEvents(events, cut, effective, meta)
    if (digest.emptyRange) {
      return fail(res, 400, 'empty-range', 'the requested range contains no complete turn')
    }

    const key = cacheKey(effective, parsed.sessionId, cut)
    const cached = readCache(cache, key)
    if (cached !== null) return send(res, 200, cached)

    const running = inflight.get(key)
    if (running !== undefined) {
      // 同一 key 已有一次生成：等它的结果，但它被取消时要照样回包，不能让客户端干等。
      const shared = await running
      if (shared === null) {
        return fail(res, 503, 'cancelled', 'the handover was cancelled before it produced a brief')
      }
      return send(res, shared.status, shared.payload)
    }

    // 客户端断开（关页面、重开、浏览器取消）时停掉在飞的模型调用，不再白烧 token。
    const abort = new AbortController()
    const onClose = () => {
      if (res.writableEnded !== true) abort.abort()
    }
    req.on('close', onClose)
    res.on('close', onClose)

    try {
      if (active.has(parsed.sessionId)) {
        return fail(res, 429, 'busy', 'another handover for this session is still running')
      }

      const promise = generate(sctx, effective, inst, digest, model, abort.signal)
      inflight.set(key, promise)
      active.set(parsed.sessionId, key)

      let outcome = null
      try {
        outcome = await promise
      } finally {
        inflight.delete(key)
        if (active.get(parsed.sessionId) === key) active.delete(parsed.sessionId)
      }

      if (outcome === null) {
        return fail(res, 503, 'cancelled', 'the handover was cancelled before it produced a brief')
      }
      if (outcome.status === 200) setCache(cache, key, outcome.payload)
      send(res, outcome.status, outcome.payload)
    } finally {
      req.off('close', onClose)
      res.off('close', onClose)
    }
  }

  async function generate(sctx, config, inst, digest, model, outerSignal) {
    const startedAt = Date.now()
    const controller = new AbortController()
    inst.controllers.add(controller)

    // 外部信号（客户端断开 / 实例 dispose）与超时信号合成一个 controller。
    const abortFromOuter = () => controller.abort()
    if (outerSignal !== undefined && outerSignal !== null) {
      if (outerSignal.aborted === true) controller.abort()
      else outerSignal.addEventListener('abort', abortFromOuter, { once: true })
    }

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, config.timeoutMs)
    const timeoutMessage = `generation exceeded ${config.timeoutMs} ms`

    // 与 DSH 会话内的 dsh-llm-retry 同源：策略归 provider 所有，在注册时解析好。
    // 每个交接请求只读一次快照；没有该 API（旧 Host）时保持单次尝试。
    const policy = providerRetryPolicy(sctx, model.provider)
    let retries = 0
    let attempts = 0
    let text = ''
    let finish

    try {
      for (;;) {
        attempts += 1
        text = ''
        finish = undefined
        let thrown = null

        try {
          const stream = sctx.llm.stream({
            provider: model.provider,
            model: model.model,
            ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
            system: systemPromptFor(config.language),
            messages: [{ role: 'user', content: [{ type: 'text', text: digest.markdown }] }],
            maxTokens: config.maxOutputTokens,
            signal: controller.signal,
          })

          for await (const chunk of stream) {
            if (chunk.type === 'text-delta') text += chunk.text
            else if (chunk.type === 'finish') finish = chunk.reason
          }
        } catch (error) {
          thrown = error
        }

        // 一次 attempt 的失败：抛出的异常，或 finish 的 error / aborted。
        const failed = thrown !== null || finish?.kind === 'error' || finish?.kind === 'aborted'
        if (!failed) break
        if (timedOut) return errorOutcome(504, 'timeout', timeoutMessage)
        if (controller.signal.aborted) return null

        const source = thrown ?? finish.failure
        const facts = failureFacts(source)
        const delayMs = retryDelay(policy, facts, retries)
        if (delayMs === null) {
          return errorOutcome(502, 'llm-failed', failureMessage(source, attempts))
        }
        if (timedOut) return errorOutcome(504, 'timeout', timeoutMessage)
        if (controller.signal.aborted) return null

        retries += 1
        console.warn(`[dsh-handover] model request failed (${String(facts.code).slice(0, 80)}); retry ${retries} in ${Math.round(delayMs)} ms`)
        const waited = await waitForRetry(delayMs, controller.signal)
        if (!waited) {
          if (timedOut) return errorOutcome(504, 'timeout', timeoutMessage)
          return null
        }
      }
    } finally {
      clearTimeout(timer)
      inst.controllers.delete(controller)
      outerSignal?.removeEventListener?.('abort', abortFromOuter)
    }

    if (finish?.kind === 'max-tokens') {
      return errorOutcome(502, 'output-truncated', 'the model hit the output token cap; a truncated brief is never returned')
    }

    const cleaned = cleanOutput(text)
    if (cleaned.length < 40) {
      return errorOutcome(502, 'empty-output', 'the model returned no usable text')
    }
    const prompt = ensureHeadings(cleaned)
    const missing = missingHeadings(cleaned)

    return {
      status: 200,
      payload: {
        ok: true,
        prompt,
        missing,
        model: model.reasoningEffort === undefined
          ? { provider: model.provider, model: model.model }
          : { provider: model.provider, model: model.model, reasoningEffort: model.reasoningEffort },
        stats: { ...digest.stats, elapsedMs: Date.now() - startedAt },
        draft: { mode: config.draftMode },
      },
    }
  }

  return instance
}

/** Read the provider-owned retry policy; a missing/old Host API means one attempt. */
function providerRetryPolicy(sctx, provider) {
  try {
    const lookup = sctx.llm?.providerRetryPolicy
    if (typeof lookup !== 'function') return null
    return lookup.call(sctx.llm, provider) ?? null
  } catch (error) {
    console.warn('[dsh-handover] provider retry policy unavailable; running a single attempt:', error instanceof Error ? error.message : String(error))
    return null
  }
}

/** Abortable wait between attempts; true means the timer elapsed. */
function waitForRetry(delayMs, signal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, Math.max(0, delayMs))
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Keep the original failure text; when retries were attempted, say how many. */
function failureMessage(value, attempts) {
  const base = messageOf(value)
  if (attempts <= 1) return base
  return `${base} (after ${attempts} attempts)`.slice(0, 300)
}

/** Resolve the generation model: the session's last header, then the default selection. */
function resolveModel(sctx, events, cut) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.seq > cut) continue
    if (event.type !== 'request/header') continue
    const config = event.data?.header?.config
    if (typeof config?.provider === 'string' && typeof config?.model === 'string') {
      return {
        provider: config.provider,
        model: config.model,
        reasoningEffort: typeof config.reasoningEffort === 'string' ? config.reasoningEffort : undefined,
      }
    }
    break
  }

  try {
    const selection = sctx.get('agentDefaultModel')?.currentSelection?.()
    if (typeof selection?.provider === 'string' && typeof selection?.model === 'string') {
      return {
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort : undefined,
      }
    }
  } catch {
    // optional service; absence is not an error
  }

  return null
}

/** Cache key: the range plus every config value that changes the artifact. */
function cacheKey(config, sessionId, cut) {
  return [
    sessionId,
    cut,
    config.draftMode,
    config.language,
    config.windowTurns,
    config.maxDigestChars,
    config.maxOutputTokens,
    config.timeoutMs,
  ].join(':')
}

/**
 * §9 规则 3：六段缺一不可。模型偶尔漏段时补上「（未提及）」，而不是把半成品
 * 交给用户。只补标题，不改模型已经写出的正文。
 */
function ensureHeadings(prompt) {
  const missing = missingHeadings(prompt)
  if (missing.length === 0) return prompt
  const blocks = missing.map((heading) => `${heading}\n（未提及）`)
  return `${prompt}\n\n${blocks.join('\n\n')}`
}

/** Cache lookup with lazy expiry. */
function readCache(cache, key) {
  const hit = cache.get(key)
  if (hit === undefined) return null
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  return hit.payload
}

/** Store one successful result, evicting the oldest entry past the cap. */
function setCache(cache, key, payload) {
  cache.set(key, { at: Date.now(), payload })
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next()
    if (oldest.done === true) break
    cache.delete(oldest.value)
  }
}

function errorOutcome(status, code, message) {
  return { status, payload: { ok: false, code, message } }
}

function messageOf(value) {
  if (typeof value === 'string') return value.slice(0, 300)
  if (value !== null && typeof value === 'object') {
    const code = typeof value.code === 'string' ? value.code : ''
    const message = typeof value.message === 'string' ? value.message : ''
    const text = [code, message].filter(Boolean).join(': ')
    if (text !== '') return text.slice(0, 300)
  }
  return 'the model request failed'
}

function send(res, status, payload) {
  if (res.writableEnded === true || res.destroyed === true) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function fail(res, status, code, message) {
  send(res, status, { ok: false, code, message })
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Read and parse a JSON body with byte and time limits. */
function readJsonBody(req, limit, waitMs) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false

    const timer = setTimeout(() => {
      finish(new HttpError(400, 'body-timeout', 'timed out while reading the request body'))
      // 超时后把剩余 body 排掉，避免半截请求长期占着连接；5s 内还没排完就强制断开。
      try {
        req.resume()
      } catch {
        // 已经结束的请求没有可排的 body
      }
      const reap = setTimeout(() => {
        if (req.complete !== true) req.destroy()
      }, 5_000)
      reap.unref?.()
    }, waitMs)

    function cleanup() {
      clearTimeout(timer)
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
    }

    function finish(error, value) {
      if (settled) return
      settled = true
      cleanup()
      if (error !== null && error !== undefined) reject(error)
      else resolve(value)
    }

    function onData(chunk) {
      size += chunk.length
      if (size > limit) {
        finish(new HttpError(400, 'body-too-large', `the request body exceeds ${limit} bytes`))
        return
      }
      chunks.push(chunk)
    }

    function onEnd() {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim() === '') {
        finish(new HttpError(400, 'invalid-json', 'the request body is empty'))
        return
      }
      try {
        finish(null, JSON.parse(raw))
      } catch {
        finish(new HttpError(400, 'invalid-json', 'the request body is not valid JSON'))
      }
    }

    function onError() {
      finish(new HttpError(400, 'bad-request', 'failed to read the request body'))
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

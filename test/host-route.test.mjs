/**
 * End-to-end tests for the host half: register the real route through `apply`
 * against a fake Cordis context, then drive it over real HTTP.
 *
 * Covers the whole request path — body reading, validation, session lookup,
 * model resolution, digest hand-off, LLM streaming, caching, single-flight,
 * busy detection, and every error code the client maps.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apply, PRESETS_PATH, ROUTE_PATH } from '../index.js'

const SINGLETON = Symbol.for('dsh-handover.host')

// ---------------------------------------------------------------- fixtures

/** Build a two-turn session log, sequence numbers ascending from 1. */
function sessionEvents({ turns = 1, reason = 'stop', tool = false } = {}) {
  const events = []
  let seq = 0
  const push = (type, data) => {
    seq += 1
    events.push({ seq, type, data, time: seq })
  }

  for (let turn = 1; turn <= turns; turn += 1) {
    push('turn/start', { turn })
    push('request/header', { header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' } } })
    push('user/message', { content: [{ type: 'text', text: `第 ${turn} 轮的用户要求，需要补全交接文档。` }] })
    push('assistant/message', {
      message: {
        content: [
          { type: 'reasoning', text: '先读文件再写。' },
          { type: 'text', text: `第 ${turn} 轮助手结论：已完成初稿。` },
        ],
      },
    })
    if (tool) {
      push('tool/call', { turn, step: 1, callId: `c${turn}`, name: 'write', arguments: JSON.stringify({ file_path: 'F:/dsh_plugins/dsh-handover/docs/DESIGN.md' }) })
      push('tool/result', { turn, step: 1, message: { toolCallId: `c${turn}`, content: [{ type: 'text', text: 'ok' }] } })
    }
    push('turn/end', { turn, reason: { kind: reason } })
  }
  return events
}

function seqOfEnd(events, turn) {
  const event = events.find(item => item.type === 'turn/end' && item.data.turn === turn)
  return event.seq
}

const BRIEF = [
  '## 目标',
  '把交接插件补完并验证。',
  '',
  '## 已完成',
  '主机路由与摘要生成已实现。',
  '',
  '## 未完成',
  '补 README 与手动验收。',
  '',
  '## 关键文件与位置',
  '- F:\\\\dsh_plugins\\\\dsh-handover\\\\index.js',
  '',
  '## 约束与偏好',
  '不新增运行时依赖。',
  '',
  '## 验收标准',
  'node --test 全绿。',
].join('\n')

/** DSH 0.3.x defaults for a provider without a custom retry policy. */
const DEFAULT_RETRY_POLICY = {
  mode: 'normal',
  maxRetries: 5,
  retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  jitterRatio: 0.1,
}

/** Same shape, but short enough for tests to wait through several retries. */
const FAST_RETRY = {
  ...DEFAULT_RETRY_POLICY,
  initialDelayMs: 5,
  maxDelayMs: 50,
  jitterRatio: 0,
}

async function* textStream(text, reason = { kind: 'stop' }) {
  yield { type: 'text-delta', text }
  yield { type: 'finish', reason }
}

/** A stream that only finishes when the caller aborts it. */
async function* abortableStream(options) {
  await new Promise((resolve) => {
    if (options.signal?.aborted === true) resolve()
    else options.signal?.addEventListener('abort', resolve, { once: true })
  })
  yield { type: 'finish', reason: { kind: 'aborted', failure: { name: 'AbortError', message: 'aborted' } } }
}

/** A stream held open until `release()` is called. */
function gatedStream(text) {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const stream = async function* () {
    await gate
    yield { type: 'text-delta', text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  return { release, stream }
}

// ----------------------------------------------------------------- harness

const servers = new Set()

/**
 * Register the route with a fake context and start a throwaway HTTP server.
 * @param {object} options
 */
async function startHost({
  events = sessionEvents(),
  readSession,
  stream,
  defaultModel,
  config = {},
  settings,
  providerRetryPolicy,
  presets = [],
  listPresets,
  omitAgentPresets = false,
} = {}) {
  const calls = {
    read: 0,
    llm: 0,
    options: [],
    policyProviders: [],
    presets: 0,
    registered: [],
    unregistered: [],
  }
  const routes = new Map()
  let injectedNames
  let injectCallback
  const retryPolicy = providerRetryPolicy === null
    ? undefined
    : (providerRetryPolicy ?? (() => DEFAULT_RETRY_POLICY))

  const sctx = {
    webServer: {
      register(candidate) {
        calls.registered.push(candidate.path)
        routes.set(candidate.path, candidate)
        let active = true
        return () => {
          if (!active) return
          active = false
          calls.unregistered.push(candidate.path)
          if (routes.get(candidate.path) === candidate) routes.delete(candidate.path)
        }
      },
    },
    agentPresets: omitAgentPresets
      ? undefined
      : {
          list: async () => {
            calls.presets += 1
            return listPresets === undefined ? presets : listPresets()
          },
        },
    sessionQuery: {
      readSession: async (sessionId) => {
        calls.read += 1
        if (readSession) return readSession(sessionId)
        return { session: { sessionId, cwd: 'F:\\dsh_plugins\\dsh-handover' }, events }
      },
    },
    llm: {
      ...(retryPolicy === undefined ? {} : {
        providerRetryPolicy: (provider) => {
          calls.policyProviders.push(provider)
          return retryPolicy(provider)
        },
      }),
      stream: (options) => {
        calls.llm += 1
        calls.options.push(options)
        return (stream ?? ((opts) => textStream(BRIEF, { kind: 'stop' })))(options)
      },
    },
    get: (name) => {
      if (name === 'agentDefaultModel') return defaultModel
      if (name === 'settings') return settings
      return undefined
    },
  }

  const ctx = {
    inject: (names, callback) => {
      injectedNames = names
      injectCallback = callback
      callback(sctx)
    },
  }
  apply(ctx, config)

  const server = http.createServer((req, res) => {
    const pathname = String(req.url ?? '').split('?')[0]
    const route = routes.get(pathname)
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    route.handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.add(server)

  const base = `http://127.0.0.1:${server.address().port}`
  const origin = `${base}${ROUTE_PATH}`
  return {
    calls,
    url: origin,
    origin,
    presetsUrl: `${base}${PRESETS_PATH}`,
    config,
    injectedNames,
    reinject: () => injectCallback(sctx),
  }
}

function shutdown() {
  for (const server of servers) {
    server.closeAllConnections?.()
    server.close()
  }
  servers.clear()
  globalThis[SINGLETON]?.dispose?.()
  delete globalThis[SINGLETON]
}

/** POST JSON (or raw text) and collect the parsed response. */
function post(url, body, { method = 'POST', contentType = 'application/json' } = {}) {
  const payload = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method,
      headers: {
        'content-type': contentType,
        'content-length': Buffer.byteLength(payload),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json
        try {
          json = JSON.parse(text)
        } catch {
          json = undefined
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}

// ------------------------------------------------------------------- tests

test('rejects non-POST methods', async () => {
  const host = await startHost()
  try {
    const res = await post(host.url, { sessionId: 's1' }, { method: 'GET' })
    assert.equal(res.status, 405)
    assert.equal(res.json.code, 'method-not-allowed')
  } finally {
    shutdown()
  }
})

test('GET presets injects agentPresets and exposes only display metadata', async () => {
  const host = await startHost({
    presets: [
      {
        id: 'research',
        name: '研究',
        description: '调研并给出结论',
        order: 20,
        broken: 'preset tool failed to activate',
        secret: 'must not leave the host',
      },
      { id: 'coding', name: '编程', order: 10 },
      { id: 'bare' },
      { id: '', name: 'invalid empty id' },
      null,
    ],
  })
  try {
    assert.deepEqual(host.injectedNames, ['webServer', 'sessionQuery', 'llm', 'agentPresets'])
    const res = await post(host.presetsUrl, undefined, { method: 'GET' })
    assert.equal(res.status, 200)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.deepEqual(res.json, {
      ok: true,
      presets: [
        {
          id: 'research',
          name: '研究',
          description: '调研并给出结论',
          order: 20,
          broken: 'preset tool failed to activate',
        },
        { id: 'coding', name: '编程', order: 10 },
        { id: 'bare' },
      ],
    })
    assert.equal(host.calls.presets, 1)
  } finally {
    shutdown()
  }
})

test('GET presets rejects other methods without reading the roster', async () => {
  const host = await startHost({ presets: [{ id: 'research', name: '研究' }] })
  try {
    const res = await post(host.presetsUrl, {})
    assert.equal(res.status, 405)
    assert.equal(res.json.code, 'method-not-allowed')
    assert.equal(host.calls.presets, 0)
  } finally {
    shutdown()
  }
})

test('GET presets returns presets-unavailable when the service is absent or fails', async () => {
  const missing = await startHost({ omitAgentPresets: true })
  try {
    const res = await post(missing.presetsUrl, undefined, { method: 'GET' })
    assert.equal(res.status, 503)
    assert.deepEqual(res.json, {
      ok: false,
      code: 'presets-unavailable',
      message: 'the agentPresets roster is unavailable',
    })
    assert.equal(missing.calls.presets, 0)
  } finally {
    shutdown()
  }

  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => warnings.push(args)
  const failing = await startHost({
    listPresets: async () => {
      throw new Error('roster exploded: secret detail')
    },
  })
  try {
    const res = await post(failing.presetsUrl, undefined, { method: 'GET' })
    assert.equal(res.status, 503)
    assert.deepEqual(res.json, {
      ok: false,
      code: 'presets-unavailable',
      message: 'failed to list agent presets',
    })
    assert.equal(res.text.includes('secret detail'), false)
    assert.equal(warnings.length, 1)
    assert.match(String(warnings[0][0]), /preset/)
  } finally {
    console.warn = originalWarn
    shutdown()
  }
})

test('re-injection replaces both routes and dispose unregisters both', async () => {
  const host = await startHost({ presets: [{ id: 'coding', name: '编程' }] })
  try {
    assert.deepEqual([...host.calls.registered].sort(), [PRESETS_PATH, ROUTE_PATH].sort())
    host.reinject()
    assert.equal(host.calls.registered.length, 4)
    assert.deepEqual([...host.calls.unregistered].sort(), [PRESETS_PATH, ROUTE_PATH].sort())

    const presets = await post(host.presetsUrl, undefined, { method: 'GET' })
    assert.equal(presets.status, 200)
    assert.equal(presets.json.presets[0].id, 'coding')

    globalThis[SINGLETON].dispose()
    assert.equal(host.calls.unregistered.length, 4)
    assert.equal((await post(host.presetsUrl, undefined, { method: 'GET' })).status, 404)
    assert.equal((await post(host.url, { sessionId: 's1' })).status, 404)
  } finally {
    shutdown()
  }
})

test('rejects a non-JSON content type', async () => {
  const host = await startHost()
  try {
    const res = await post(host.url, 'sessionId=s1', { contentType: 'text/plain' })
    assert.equal(res.status, 415)
    assert.equal(res.json.code, 'unsupported-media-type')
  } finally {
    shutdown()
  }
})

test('rejects malformed and empty bodies', async () => {
  const host = await startHost()
  try {
    const broken = await post(host.url, '{"sessionId":')
    assert.equal(broken.status, 400)
    assert.equal(broken.json.code, 'invalid-json')

    const empty = await post(host.url, '')
    assert.equal(empty.status, 400)
    assert.equal(empty.json.code, 'invalid-json')
  } finally {
    shutdown()
  }
})

test('rejects a body above maxBodyBytes', async () => {
  const host = await startHost({ config: { maxBodyBytes: 1024 } })
  try {
    const res = await post(host.url, JSON.stringify({ sessionId: 's1', pad: 'x'.repeat(4000) }))
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'body-too-large')
  } finally {
    shutdown()
  }
})

test('validates sessionId and endSeq', async () => {
  const host = await startHost()
  try {
    for (const body of [
      {},
      { sessionId: '' },
      { sessionId: '   ' },
      { sessionId: 'x'.repeat(201) },
      { sessionId: 'bad\u0000id' },
      { sessionId: 's1', endSeq: -1 },
      { sessionId: 's1', endSeq: 1.5 },
    ]) {
      const res = await post(host.url, body)
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`)
      assert.equal(res.json.code, 'bad-request')
    }

    const array = await post(host.url, '[]')
    assert.equal(array.status, 400)

    const turns = await post(host.url, { sessionId: 's1', windowTurns: 101 })
    assert.equal(turns.status, 400)
    assert.equal(turns.json.code, 'bad-request')
  } finally {
    shutdown()
  }
})

test('maps a failed session read to 404', async () => {
  const host = await startHost({
    readSession: () => { throw new Error('unknown session') },
  })
  try {
    const res = await post(host.url, { sessionId: 'missing' })
    assert.equal(res.status, 404)
    assert.equal(res.json.code, 'session-not-found')
  } finally {
    shutdown()
  }
})

test('reports an empty range before calling the model', async () => {
  const empty = await startHost({ events: [] })
  try {
    const res = await post(empty.url, { sessionId: 's1' })
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'empty-range')
    assert.equal(empty.calls.llm, 0)
  } finally {
    shutdown()
  }

  const events = sessionEvents()
  const partial = await startHost({ events: events.filter(event => event.type !== 'turn/end') })
  try {
    const res = await post(partial.url, { sessionId: 's1' })
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'empty-range')
    assert.equal(partial.calls.llm, 0)
  } finally {
    shutdown()
  }
})

test('reports no model when the session has no header and no default', async () => {
  const host = await startHost({
    events: sessionEvents().filter(event => event.type !== 'request/header'),
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 422)
    assert.equal(res.json.code, 'no-model')
    assert.equal(host.calls.llm, 0)
  } finally {
    shutdown()
  }
})

test('falls back to the default model selection', async () => {
  const host = await startHost({
    events: sessionEvents().filter(event => event.type !== 'request/header'),
    defaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'high' }) },
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.deepEqual(res.json.model, { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    assert.equal(host.calls.options[0].reasoningEffort, 'high')
  } finally {
    shutdown()
  }
})

test('generates a brief from a complete turn', async () => {
  const events = sessionEvents({ turns: 2, tool: true })
  const host = await startHost({ events })
  try {
    const res = await post(host.url, { sessionId: 'sess-1', endSeq: seqOfEnd(events, 2) })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.prompt, BRIEF)
    assert.deepEqual(res.json.model, { provider: 'deepseek', model: 'deepseek-v4-pro' })
    assert.deepEqual(res.json.draft, { mode: 'append' })
    assert.equal(res.json.stats.turns, 2)
    assert.equal(res.json.stats.toolCalls, 2)
    assert.equal(res.json.stats.files, 1)
    assert.ok(res.json.stats.chars > 0)
    assert.equal(typeof res.json.stats.elapsedMs, 'number')
    assert.deepEqual(res.json.missing, [])

    const options = host.calls.options[0]
    assert.equal(options.provider, 'deepseek')
    assert.equal(options.model, 'deepseek-v4-pro')
    assert.equal(options.maxTokens, 8192)
    assert.equal(options.messages.length, 1)
    assert.match(options.messages[0].content[0].text, /# 会话交接素材/)
    assert.match(options.messages[0].content[0].text, /F:\\dsh_plugins\\dsh-handover\\docs\\DESIGN\.md/)
    assert.match(options.system, /会话交接员/)
    assert.equal(options.signal.aborted, false)
  } finally {
    shutdown()
  }
})

test('strips one wrapping code fence from the brief', async () => {
  const host = await startHost({ stream: () => textStream(`\`\`\`markdown\n${BRIEF}\n\`\`\``) })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.equal(res.json.prompt, BRIEF)
  } finally {
    shutdown()
  }
})

test('caps the folded window at windowTurns', async () => {
  const events = sessionEvents({ turns: 5 })
  const host = await startHost({ events, config: { windowTurns: 2 } })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.equal(res.json.stats.turns, 2)
    assert.equal(res.json.stats.omittedTurns, 3)
    const digest = host.calls.options[0].messages[0].content[0].text
    assert.match(digest, /已省略较早的 3 轮/)
  } finally {
    shutdown()
  }
})

test('honours a windowTurns override and keys the cache by it', async () => {
  const events = sessionEvents({ turns: 5 })
  const host = await startHost({ events, config: { windowTurns: 5 } })
  try {
    const two = await post(host.url, { sessionId: 's1', windowTurns: 2 })
    assert.equal(two.status, 200)
    assert.equal(two.json.stats.turns, 2)
    assert.equal(two.json.stats.omittedTurns, 3)
    assert.match(host.calls.options[0].messages[0].content[0].text, /已省略较早的 3 轮/)

    const cached = await post(host.url, { sessionId: 's1', windowTurns: 2 })
    assert.equal(cached.status, 200)
    assert.equal(host.calls.llm, 1)

    const three = await post(host.url, { sessionId: 's1', windowTurns: 3 })
    assert.equal(three.status, 200)
    assert.equal(three.json.stats.turns, 3)
    assert.equal(host.calls.llm, 2)

    const configured = await post(host.url, { sessionId: 's1' })
    assert.equal(configured.status, 200)
    assert.equal(configured.json.stats.turns, 5)
    assert.equal(host.calls.llm, 3)
  } finally {
    shutdown()
  }
})

test('honours an endSeq that cuts the log short', async () => {
  const events = sessionEvents({ turns: 3 })
  const host = await startHost({ events })
  try {
    const res = await post(host.url, { sessionId: 's1', endSeq: seqOfEnd(events, 1) })
    assert.equal(res.status, 200)
    assert.equal(res.json.stats.turns, 1)
    assert.equal(host.calls.options[0].messages[0].content[0].text.includes('第 2 轮'), false)
  } finally {
    shutdown()
  }
})

test('caches a successful result and serves it without a second model call', async () => {
  const host = await startHost()
  try {
    const first = await post(host.url, { sessionId: 's1' })
    const second = await post(host.url, { sessionId: 's1' })
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(second.json.prompt, first.json.prompt)
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('collapses concurrent identical requests into one model call', async () => {
  const gated = gatedStream(BRIEF)
  const host = await startHost({ stream: gated.stream })
  try {
    const both = Promise.all([
      post(host.url, { sessionId: 's1' }),
      post(host.url, { sessionId: 's1' }),
    ])
    await new Promise((resolve) => setTimeout(resolve, 50))
    gated.release()
    const [first, second] = await both
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('refuses a second range of the same session while one is running', async () => {
  const events = sessionEvents({ turns: 2 })
  const gated = gatedStream(BRIEF)
  const host = await startHost({ events, stream: gated.stream })
  try {
    const first = post(host.url, { sessionId: 's1', endSeq: seqOfEnd(events, 1) })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const second = await post(host.url, { sessionId: 's1', endSeq: seqOfEnd(events, 2) })
    assert.equal(second.status, 429)
    assert.equal(second.json.code, 'busy')
    gated.release()
    assert.equal((await first).status, 200)
  } finally {
    shutdown()
  }
})

test('maps an output cap hit to output-truncated', async () => {
  const host = await startHost({ stream: (options) => textStream('前半段', { kind: 'max-tokens' }) })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'output-truncated')
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('maps a provider error finish to llm-failed', async () => {
  const host = await startHost({
    stream: (options) => textStream('', { kind: 'error', failure: { code: 'AUTH', message: 'bad key' } }),
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'llm-failed')
    assert.match(res.json.message, /AUTH/)
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('maps a thrown stream to llm-failed', async () => {
  const host = await startHost({
    stream: () => (async function* () { throw new Error('socket closed') })(),
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'llm-failed')
    assert.match(res.json.message, /socket closed/)
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('maps too little output to empty-output', async () => {
  const host = await startHost({ stream: (options) => textStream('太短') })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'empty-output')
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('aborts a generation that exceeds timeoutMs and answers 504', async () => {
  const host = await startHost({ stream: abortableStream, config: { timeoutMs: 1000 } })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 504)
    assert.equal(res.json.code, 'timeout')
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('retries a retryable error finish and returns only the successful attempt text', async () => {
  let attempt = 0
  const host = await startHost({
    providerRetryPolicy: () => FAST_RETRY,
    stream: () => {
      attempt += 1
      if (attempt === 1) {
        return (async function* () {
          yield { type: 'text-delta', text: 'STALE-FIRST-ATTEMPT' }
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } } }
        })()
      }
      return textStream(BRIEF)
    },
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.prompt.includes('STALE-FIRST-ATTEMPT'), false)
    assert.match(res.json.prompt, /把交接插件补完并验证/)
    assert.equal(host.calls.llm, 2)
    assert.equal(attempt, 2)
    assert.deepEqual(host.calls.policyProviders, ['deepseek'])
  } finally {
    shutdown()
  }
})

test('retries a retryable thrown stream error and then succeeds', async () => {
  let attempt = 0
  const host = await startHost({
    providerRetryPolicy: () => FAST_RETRY,
    stream: () => {
      attempt += 1
      if (attempt === 1) {
        return (async function* () {
          const error = new Error('socket reset')
          error.code = 'TRANSPORT'
          throw error
        })()
      }
      return textStream(BRIEF)
    },
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.match(res.json.prompt, /把交接插件补完并验证/)
    assert.equal(host.calls.llm, 2)
  } finally {
    shutdown()
  }
})

test('stops at the provider maxRetries and reports attempts on the final failure', async () => {
  const host = await startHost({
    providerRetryPolicy: () => ({ ...FAST_RETRY, maxRetries: 2 }),
    stream: () => textStream('', { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'too many requests' } }),
  })
  try {
    const first = await post(host.url, { sessionId: 's1' })
    assert.equal(first.status, 502)
    assert.equal(first.json.code, 'llm-failed')
    assert.match(first.json.message, /too many requests/)
    assert.match(first.json.message, /after 3 attempts/)
    assert.equal(host.calls.llm, 3)

    const second = await post(host.url, { sessionId: 's1' })
    assert.equal(second.status, 502)
    assert.match(second.json.message, /after 3 attempts/)
    assert.equal(host.calls.llm, 6, 'failed results are not cached and the retry budget resets per request')
  } finally {
    shutdown()
  }
})

test('timeoutMs covers retry backoff and answers timeout without another attempt', async () => {
  const host = await startHost({
    providerRetryPolicy: () => ({ ...FAST_RETRY, initialDelayMs: 5000, maxDelayMs: 10_000 }),
    stream: () => textStream('', { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } }),
    config: { timeoutMs: 1000 },
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 504)
    assert.equal(res.json.code, 'timeout')
    assert.match(res.json.message, /1000 ms/)
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('disposal during retry backoff cancels the run without another attempt', async () => {
  const host = await startHost({
    providerRetryPolicy: () => ({ ...FAST_RETRY, initialDelayMs: 5000, maxDelayMs: 10_000 }),
    stream: () => textStream('', { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } }),
  })
  try {
    const owner = post(host.url, { sessionId: 's1' })
    const deadline = Date.now() + 2000
    while (host.calls.llm === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(host.calls.llm, 1)

    globalThis[SINGLETON].dispose()
    const res = await owner
    assert.equal(res.status, 503)
    assert.equal(res.json.code, 'cancelled')
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('keeps a single attempt when the Host does not expose providerRetryPolicy', async () => {
  const host = await startHost({
    providerRetryPolicy: null,
    stream: () => textStream('', { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } }),
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'llm-failed')
    assert.doesNotMatch(res.json.message, /after/)
    assert.equal(host.calls.llm, 1)
    assert.deepEqual(host.calls.policyProviders, [])
  } finally {
    shutdown()
  }
})

test('falls back to a single attempt when reading the retry policy throws', async () => {
  const host = await startHost({
    providerRetryPolicy: () => { throw new Error('policy unavailable') },
    stream: () => textStream('', { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } }),
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 502)
    assert.equal(res.json.code, 'llm-failed')
    assert.equal(host.calls.llm, 1)
  } finally {
    shutdown()
  }
})

test('always retry policy retries a code outside the normal list', async () => {
  let attempt = 0
  const host = await startHost({
    providerRetryPolicy: () => ({ mode: 'always', initialDelayMs: 5, maxDelayMs: 50, jitterRatio: 0 }),
    stream: () => {
      attempt += 1
      return attempt === 1
        ? textStream('', { kind: 'error', failure: { code: 'AUTH', message: 'bad key' } })
        : textStream(BRIEF)
    },
  })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.match(res.json.prompt, /把交接插件补完并验证/)
    assert.equal(host.calls.llm, 2)
  } finally {
    shutdown()
  }
})

test('dispose unregisters the route', async () => {
  const host = await startHost()
  try {
    assert.equal((await post(host.url, { sessionId: 's1' })).status, 200)
    globalThis[SINGLETON].dispose()
    assert.equal(globalThis[SINGLETON], undefined)
    assert.equal((await post(host.url, { sessionId: 's1' })).status, 404)
  } finally {
    shutdown()
  }
})

test('answers 503 cancelled to the owner and its waiter when disposal aborts the run', async () => {
  const host = await startHost({ stream: abortableStream })
  try {
    const owner = post(host.url, { sessionId: 's1' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const waiter = post(host.url, { sessionId: 's1' })
    await new Promise((resolve) => setTimeout(resolve, 100))

    globalThis[SINGLETON].dispose()

    const [first, second] = await Promise.all([owner, waiter])
    assert.equal(first.status, 503)
    assert.equal(first.json.code, 'cancelled')
    assert.equal(second.status, 503)
    assert.equal(second.json.code, 'cancelled')
  } finally {
    shutdown()
  }
})

test('aborts the in-flight generation when the client disconnects', async () => {
  const signals = []
  const host = await startHost({
    stream: (options) => {
      signals.push(options.signal)
      return abortableStream(options)
    },
  })
  try {
    const body = JSON.stringify({ sessionId: 's1' })
    await new Promise((resolve) => {
      const req = http.request(host.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      })
      req.on('error', () => resolve())
      req.end(body)
      setTimeout(() => {
        req.destroy()
        resolve()
      }, 100)
    })

    const deadline = Date.now() + 2000
    while (Date.now() < deadline && signals[0]?.aborted !== true) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(signals.length, 1)
    assert.equal(signals[0].aborted, true)
  } finally {
    shutdown()
  }
})

test('fills a missing mandatory section with （未提及）', async () => {
  const partial = BRIEF.replace(/## 验收标准[\s\S]*$/, '').trimEnd()
  const host = await startHost({ stream: () => textStream(partial) })
  try {
    const res = await post(host.url, { sessionId: 's1' })
    assert.equal(res.status, 200)
    assert.match(res.json.prompt, /## 验收标准\n（未提及）$/)
    assert.deepEqual(res.json.missing, ['## 验收标准'])
  } finally {
    shutdown()
  }
})


// ------------------------------------------------------- settings save proxy

/** A settings service double that enforces revision checks like the real one. */
function fakeSettings({ revision = 0, value = { windowTurns: 6 } } = {}) {
  const calls = { mutate: [], describe: 0 }
  return {
    calls,
    get writable() { return true },
    async mutate(ns, ops, expected) {
      calls.mutate.push({ ns, ops, expected })
      if (expected !== revision) {
        const error = new Error('stale revision')
        error.code = 'stale-revision'
        throw error
      }
      revision += 1
      for (const op of ops) value[op.path[0]] = op.value
      return value
    },
    async describe() {
      calls.describe += 1
      // DSH 0.3.0-rc.1: describe() returns SettingsDescriptor[].
      return [{ ns: 'dsh-handover', value, revision }]
    },
  }
}

test('save applies operations host-side and answers with the fresh view', async () => {
  const settings = fakeSettings()
  const host = await startHost({ settings })
  try {
    const res = await post(`${host.origin}?save=1`, {
      ops: [{ op: 'set', path: ['windowTurns'], value: 4 }],
      expectedRevision: 0,
    })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.revision, 1)
    assert.equal(res.json.value.windowTurns, 4)
    assert.deepEqual(settings.calls.mutate, [{
      ns: 'dsh-handover',
      ops: [{ op: 'set', path: ['windowTurns'], value: 4 }],
      expected: 0,
    }])
  } finally {
    shutdown()
  }
})

test('save reports a stale revision instead of a transport error', async () => {
  const settings = fakeSettings({ revision: 3 })
  const host = await startHost({ settings })
  try {
    const res = await post(`${host.origin}?save=1`, {
      ops: [{ op: 'set', path: ['windowTurns'], value: 4 }],
      expectedRevision: 0,
    })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, false)
    assert.equal(res.json.code, 'stale-revision')
  } finally {
    shutdown()
  }
})

test('save rejects unknown fields before touching the settings service', async () => {
  const settings = fakeSettings()
  const host = await startHost({ settings })
  try {
    const res = await post(`${host.origin}?save=1`, {
      ops: [{ op: 'set', path: ['notAField'], value: 1 }],
      expectedRevision: 0,
    })
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'bad-request')
    assert.equal(settings.calls.mutate.length, 0)
  } finally {
    shutdown()
  }
})

test('save rejects non-set operations and empty ops', async () => {
  const host = await startHost({ settings: fakeSettings() })
  try {
    const unset = await post(`${host.origin}?save=1`, {
      ops: [{ op: 'unset', path: ['windowTurns'] }],
      expectedRevision: 0,
    })
    assert.equal(unset.status, 400)
    const empty = await post(`${host.origin}?save=1`, { ops: [], expectedRevision: 0 })
    assert.equal(empty.status, 400)
  } finally {
    shutdown()
  }
})

test('save answers 503 when the settings service is absent', async () => {
  const host = await startHost()
  try {
    const res = await post(`${host.origin}?save=1`, {
      ops: [{ op: 'set', path: ['windowTurns'], value: 4 }],
      expectedRevision: 0,
    })
    assert.equal(res.status, 503)
    assert.equal(res.json.code, 'settings-unavailable')
  } finally {
    shutdown()
  }
})

test('describe returns the namespace value and revision', async () => {
  const settings = fakeSettings({ revision: 7, value: { windowTurns: 2 } })
  const host = await startHost({ settings })
  try {
    const res = await post(`${host.origin}?describe=1`, {})
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.revision, 7)
    assert.equal(res.json.value.windowTurns, 2)
  } finally {
    shutdown()
  }
})

test('describe still accepts the pre-0.3 { namespaces } snapshot', async () => {
  const settings = {
    writable: undefined,
    async describe() {
      return { writable: true, namespaces: [{ ns: 'dsh-handover', value: { windowTurns: 5 }, revision: 2 }] }
    },
  }
  const host = await startHost({ settings })
  try {
    const res = await post(`${host.origin}?describe=1`, {})
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.revision, 2)
    assert.equal(res.json.value.windowTurns, 5)
    assert.equal(res.json.writable, true)
  } finally {
    shutdown()
  }
})

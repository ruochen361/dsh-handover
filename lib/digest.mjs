/**
 * Pure digest: fold a slice of a session log into a compact handover dossier.
 *
 * No I/O and no knowledge of Cordis: the route hands over `events` from
 * `sessionQuery.readSession`, a cut sequence, and the resolved config. Unknown
 * event types, plugin records, and events outside a turn are ignored on
 * purpose — the dossier is a lossy summary, not a replay log.
 */

const CAP_LEVELS = [
  { user: 4000, assistant: 1500, assistantPerTurn: 3000, toolResult: 200 },
  { user: 2400, assistant: 1000, assistantPerTurn: 1800, toolResult: 120 },
  { user: 1400, assistant: 600, assistantPerTurn: 1000, toolResult: 60 },
  { user: 800, assistant: 300, assistantPerTurn: 600, toolResult: 0 },
]

const TOOL_CALL_CAP = 240
const TOOL_RESULT_CAP = 200
const MAX_FILES = 40

/** Argument fields worth keeping, in priority order. */
const ARG_FIELDS = ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'query', 'url']

/** Argument fields whose value is a file path. */
function isPathField(key) {
  return PATH_FIELDS.has(key)
}

const READ_TOOLS = new Set(['read', 'grep', 'glob', 'list', 'ls', 'find', 'view'])
const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'create', 'delete', 'move'])
const PATH_FIELDS = new Set(['file_path', 'path', 'notebook_path'])

/**
 * Fold session events into dossier markdown plus stats.
 * @param {Array<{seq: number, type: string, data: any}>} events - full session log, asc by seq.
 * @param {number} cutSeq - inclusive upper bound (normally the turn/end sequence).
 * @param {import('./config.mjs').CONFIG_DEFAULTS} config - resolved configuration.
 * @param {{sessionId?: string, cwd?: string, model?: string}} [meta] - session identity for the header.
 * @returns {{markdown: string, stats: object, files: Array<object>, emptyRange: boolean}}
 */
export function foldEvents(events, cutSeq, config, meta = {}) {
  const { turns: completeTurns, strayEvents, model } = groupTurns(events, cutSeq)
  const stats = {
    turns: 0,
    events: 0,
    chars: 0,
    toolCalls: 0,
    files: 0,
    omittedTurns: 0,
    strayEvents,
    truncated: false,
  }

  if (completeTurns.length === 0) {
    return { markdown: '', stats, files: [], emptyRange: true }
  }

  const windowTurns = completeTurns.slice(-config.windowTurns)
  const omitted = completeTurns.length - windowTurns.length
  const targetTurn = windowTurns.at(-1).turn
  const header = { ...meta, model: meta.model ?? model }

  let kept = windowTurns
  let keptOmitted = omitted
  let rendered = ''
  let truncated = false

  for (;;) {
    rendered = renderDossier(kept, keptOmitted, header, cutSeq, config.maxDigestChars)
    if (rendered.text.length <= config.maxDigestChars) {
      truncated = rendered.level > 0 || rendered.trimmed === true
      break
    }
    if (kept.length <= 1) {
      rendered = {
        text: hardTruncate(rendered.text, config.maxDigestChars),
        level: 99,
        files: rendered.files,
        trimmed: rendered.trimmed === true,
      }
      truncated = true
      break
    }
    kept = kept.slice(1)
    keptOmitted += 1
  }

  stats.turns = kept.length
  stats.events = kept.reduce((sum, turn) => sum + turn.eventCount, 0)
  stats.toolCalls = kept.reduce((sum, turn) => sum + turn.calls.length, 0)
  stats.omittedTurns = keptOmitted
  stats.truncated = truncated
  stats.files = rendered.files.length
  stats.chars = rendered.text.length

  const files = rendered.files.map(file => ({
    path: file.path,
    kind: file.kinds.has('write') && file.kinds.has('read') ? 'readwrite' : file.kinds.has('write') ? 'write' : 'read',
    turn: file.turn,
  }))

  return {
    markdown: rendered.text,
    stats,
    files,
    emptyRange: false,
    targetTurn,
  }
}

/** Group the slice into complete turns and pull the last request header's model. */
function groupTurns(events, cutSeq) {
  const turns = []
  let current = null
  let strayEvents = 0
  let model = ''

  for (const event of events) {
    if (event.seq > cutSeq) break
    const type = event.type

    if (type === 'request/header') {
      const config = event.data?.header?.config
      if (typeof config?.provider === 'string' && typeof config?.model === 'string') {
        model = `${config.provider}/${config.model}`
      }
      continue
    }

    if (type === 'turn/start') {
      current = {
        turn: event.data.turn,
        startSeq: event.seq,
        endSeq: undefined,
        reason: 'unknown',
        users: [],
        assistants: [],
        calls: [],
        eventCount: 0,
      }
      turns.push(current)
      current.eventCount += 1
      continue
    }

    if (!current) {
      strayEvents += 1
      continue
    }

    current.eventCount += 1

    switch (type) {
      case 'user/message': {
        current.users.push(textOf(event.data?.content))
        break
      }
      case 'assistant/message': {
        current.assistants.push(textOf(event.data?.message?.content))
        break
      }
      case 'tool/call': {
        current.calls.push({
          seq: event.seq,
          callId: typeof event.data?.callId === 'string' ? event.data.callId : undefined,
          name: String(event.data?.name ?? 'tool'),
          argumentsText: String(event.data?.arguments ?? ''),
          result: undefined,
        })
        break
      }
      case 'tool/result': {
        const callId = typeof event.data?.message?.toolCallId === 'string'
          ? event.data.message.toolCallId
          : undefined
        // 并行工具的结果可能乱序回来：只按 callId 配对，不再"猜第一个空位"。
        const call = callId === undefined
          ? undefined
          : current.calls.find(candidate => candidate.callId === callId)
        const result = {
          text: textOf(event.data?.message?.content).split('\n')[0] ?? '',
          error: event.data?.error,
        }
        if (call !== undefined) {
          call.result = result
        } else {
          // 日志被裁剪（例如窗口外调用的结果）时仍保留证据，但不伪造配对。
          current.calls.push({
            seq: event.seq,
            callId,
            name: 'tool',
            argumentsText: '',
            result,
            unmatched: true,
          })
        }
        break
      }
      case 'turn/end': {
        current.endSeq = event.seq
        current.reason = String(event.data?.reason?.kind ?? 'unknown')
        current = null
        break
      }
      default:
        break
    }
  }

  return {
    turns: turns.filter(turn => turn.endSeq !== undefined && turn.endSeq <= cutSeq),
    strayEvents,
    model,
  }
}

/** Render the dossier, trying tighter and tighter caps until it fits. */
function renderDossier(turns, omitted, meta, cutSeq, limit) {
  const files = collectFiles(turns)
  let best = null

  for (let level = 0; level < CAP_LEVELS.length; level += 1) {
    const caps = CAP_LEVELS[level]
    const rendered = renderText(turns, omitted, meta, cutSeq, caps, files)
    best = { ...rendered, level, files }
    if (rendered.text.length <= limit || level === CAP_LEVELS.length - 1) break
  }

  return best
}

/** Render one pass of dossier text at the given caps. */
function renderText(turns, omitted, meta, cutSeq, caps, files) {
  const lines = []
  lines.push('# 会话交接素材')
  lines.push(`- 会话：${meta.sessionId ?? '未知'}`)
  if (meta.cwd) lines.push(`- 工作区：${meta.cwd}`)
  const first = turns[0].turn
  const last = turns.at(-1).turn
  const count = turns.length + omitted
  lines.push(`- 覆盖：第 ${first}–${last} 轮（共 ${count} 轮${meta.model ? `，模型 ${meta.model}` : ''}）`)
  lines.push(`- 截止：turn ${last} / seq ${cutSeq}`)
  if (omitted > 0) lines.push(`（已省略较早的 ${omitted} 轮）`)
  lines.push('')

  let trimmed = false

  for (const turn of turns) {
    lines.push(`## 第 ${turn.turn} 轮（${turn.reason}）`)

    const userText = turn.users.filter(Boolean).join('\n\n')
    if (userText) {
      const piece = truncate(userText, caps.user)
      if (piece.length < userText.length) trimmed = true
      lines.push(`用户：${piece}`)
    }

    let assistantBudget = caps.assistantPerTurn
    for (const raw of turn.assistants) {
      if (!raw) continue
      if (assistantBudget <= 0) break
      const piece = truncate(raw, Math.min(caps.assistant, assistantBudget))
      assistantBudget -= piece.length
      if (piece.length < raw.length) trimmed = true
      if (piece) lines.push(`助手：${piece}`)
    }

    for (const call of turn.calls) {
      const line = toolLine(call, caps)
      if (line.length > 0) lines.push(line)
    }

    lines.push('')
  }

  if (files.length > 0) {
    lines.push('## 涉及文件')
    for (const file of files) {
      const kind = file.kinds.has('write') && file.kinds.has('read')
        ? '读+写'
        : file.kinds.has('write') ? '写' : '读'
      lines.push(`- ${file.path}（${kind}，第 ${file.turn} 轮）`)
    }
    lines.push('')
  }

  if (trimmed) lines.push('（文本已截断）')

  return { text: lines.join('\n').trimEnd(), trimmed }
}

/** One tool call line: name+argument → outcome. */
function toolLine(call, caps) {
  const args = pickArgument(call.argumentsText)
  const argText = args === null
    ? truncate(call.argumentsText, TOOL_CALL_CAP)
    : `${args.key}=${quote(isPathField(args.key) ? normalizePath(args.value) : args.value)}`
  const head = call.unmatched === true
    ? '（未匹配的工具结果）'
    : `${call.name}(${truncate(argText, TOOL_CALL_CAP)})`

  if (call.result === undefined) return `- ${head} → （无结果）`
  const failed = Boolean(call.result.error) || call.result.failed === true
  const marker = failed
    ? `error(${call.result.error?.code ?? call.result.error?.name ?? 'error'})`
    : 'ok'
  const detail = caps.toolResult > 0 && call.result.text
    ? `：${truncate(call.result.text, caps.toolResult)}`
    : ''
  return `- ${head} → ${marker}${detail}`
}

/** Extract the highest-priority argument field from raw JSON argument text. */
function pickArgument(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  for (const key of ARG_FIELDS) {
    const value = parsed[key]
    if (typeof value === 'string' && value.trim() !== '') return { key, value }
  }
  return null
}

/** Collect involved files from the calls in the kept window. */function collectFiles(turns) {
  const map = new Map()

  for (const turn of turns) {
    for (const call of turn.calls) {
      const args = pickArgument(call.argumentsText)
      if (args === null) continue
      if (!isPathField(args.key)) continue
      const display = normalizePath(args.value)
      const key = display.toLowerCase()
      const existing = map.get(key)
      const kind = WRITE_TOOLS.has(call.name.toLowerCase())
        ? 'write'
        : READ_TOOLS.has(call.name.toLowerCase()) ? 'read' : 'read'
      if (existing) {
        existing.lastSeq = call.seq
        existing.turn = turn.turn
        existing.kinds.add(kind)
      } else {
        map.set(key, { path: display, lastSeq: call.seq, turn: turn.turn, kinds: new Set([kind]) })
      }
    }
  }

  return [...map.values()]
    .sort((a, b) => b.lastSeq - a.lastSeq)
    .slice(0, MAX_FILES)
}

/** Windows drive paths display with backslashes; no other rewriting. */
function normalizePath(value) {
  return /^[A-Za-z]:[\\/]/.test(value) ? value.replace(/\//g, '\\') : value
}

/** Extract text blocks from a message content array; drops reasoning and attachments. */
function textOf(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/** Hard-cut the whole dossier when even the tightest caps overflow. */
function hardTruncate(text, max) {
  if (text.length <= max) return text
  const marker = '\n（文本已截断）'
  if (max <= marker.length + 1) return '…'
  return text.slice(0, max - marker.length) + marker
}

/** Cut a string to `max` characters, marking the cut. */
function truncate(value, max) {  const text = String(value ?? '')
  if (!Number.isFinite(max) || max <= 0) return ''
  if (text.length <= max) return text
  if (max === 1) return '…'
  return text.slice(0, max - 1) + '…'
}

/** Quote a value for display without JSON-escaping Windows backslashes. */
function quote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`
}

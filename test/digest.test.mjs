import test from 'node:test'
import assert from 'node:assert/strict'

import { CONFIG_DEFAULTS } from '../lib/config.mjs'
import { foldEvents } from '../lib/digest.mjs'

const cfg = (patch = {}) => ({ ...CONFIG_DEFAULTS, ...patch })

const event = (seq, type, data) => ({ seq, time: seq, type, data })

const userMessage = (seq, text) => event(seq, 'user/message', {
  id: `u${seq}`,
  role: 'user',
  content: [{ type: 'text', text }],
  source: { kind: 'user' },
})

const assistantMessage = (seq, turn, blocks) => event(seq, 'assistant/message', {
  turn,
  step: 1,
  message: {
    id: `a${seq}`,
    role: 'assistant',
    content: blocks,
    source: { kind: 'model' },
  },
  stream: [],
})

const toolCall = (seq, turn, callId, name, args) => event(seq, 'tool/call', {
  turn,
  step: 1,
  callId,
  name,
  arguments: args,
})

const toolResult = (seq, turn, callId, text, error) => event(seq, 'tool/result', {
  turn,
  step: 1,
  message: {
    id: `r${seq}`,
    role: 'tool',
    toolCallId: callId,
    content: text === null ? [] : [{ type: 'text', text }],
    source: { kind: 'tool' },
  },
  ...(error === undefined ? {} : { error }),
})

function twoTurns() {
  return [
    event(1, 'request/header', { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' }),
    event(2, 'turn/start', { turn: 1 }),
    userMessage(3, '修复登录'),
    assistantMessage(4, 1, [
      { type: 'reasoning', text: '内部推理不应出现' },
      { type: 'text', text: '看 src/auth.ts' },
    ]),
    toolCall(5, 1, 'c1', 'Read', '{"file_path":"F:/repo/src/auth.ts"}'),
    toolResult(6, 1, 'c1', 'export function login() {}'),
    event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    event(8, 'turn/start', { turn: 2 }),
    userMessage(9, '跑测试'),
    toolCall(10, 2, 'c2', 'Bash', '{"command":"pnpm test"}'),
    toolResult(11, 2, 'c2', 'exit 1', { name: 'ShellError', code: 'exit-1' }),
    event(12, 'turn/end', { turn: 2, reason: { kind: 'completed' } }),
  ]
}

test('folds two turns into a dossier with header, turns and stats', () => {
  const events = twoTurns()
  const out = foldEvents(events, 12, cfg(), { sessionId: 's1', cwd: 'F:\\repo' })

  assert.equal(out.emptyRange, false)
  assert.equal(out.targetTurn, 2)
  assert.match(out.markdown, /^# 会话交接素材/)
  assert.match(out.markdown, /- 会话：s1/)
  assert.match(out.markdown, /- 工作区：F:\\repo/)
  assert.match(out.markdown, /- 覆盖：第 1–2 轮（共 2 轮，模型 deepseek\/deepseek-chat）/)
  assert.match(out.markdown, /- 截止：turn 2 \/ seq 12/)
  assert.match(out.markdown, /## 第 1 轮（completed）/)
  assert.match(out.markdown, /用户：修复登录/)
  assert.match(out.markdown, /助手：看 src\/auth\.ts/)
  assert.match(out.markdown, /- Read\(file_path="F:\\repo\\src\\auth\.ts"\) → ok：export function login\(\) \{\}/)
  assert.match(out.markdown, /- Bash\(command="pnpm test"\) → error\(exit-1\)：exit 1/)
  assert.equal(out.stats.turns, 2)
  assert.equal(out.stats.toolCalls, 2)
  assert.equal(out.stats.files, 1)
})

test('drops reasoning blocks entirely', () => {
  const out = foldEvents(twoTurns(), 12, cfg(), { sessionId: 's1' })
  assert.equal(out.markdown.includes('内部推理不应出现'), false)
})

test('windowTurns keeps the latest turns and marks the omission', () => {
  const out = foldEvents(twoTurns(), 12, cfg({ windowTurns: 1 }), { sessionId: 's1' })
  assert.equal(out.stats.turns, 1)
  assert.equal(out.stats.omittedTurns, 1)
  assert.match(out.markdown, /（已省略较早的 1 轮）/)
  assert.match(out.markdown, /## 第 2 轮（completed）/)
  assert.equal(out.markdown.includes('## 第 1 轮'), false)
})

test('drops the earliest turns before truncating text', () => {
  const events = twoTurns()
  events[2] = userMessage(3, 'x'.repeat(5000))
  const out = foldEvents(events, 12, cfg({ maxDigestChars: 1000 }), { sessionId: 's1' })
  assert.ok(out.markdown.length <= 1000, `length ${out.markdown.length}`)
  assert.equal(out.stats.omittedTurns, 1)
  assert.match(out.markdown, /（已省略较早的 1 轮）/)
})

test('truncates a single oversized turn and marks it', () => {
  const events = twoTurns().slice(0, 7)
  events[2] = userMessage(3, 'x'.repeat(5000))
  const out = foldEvents(events, 7, cfg({ maxDigestChars: 1000 }), { sessionId: 's1' })
  assert.ok(out.markdown.length <= 1000, `length ${out.markdown.length}`)
  assert.equal(out.stats.truncated, true)
  assert.match(out.markdown, /（文本已截断）/)
})

test('caps long assistant text per message', () => {
  const events = twoTurns()
  events[3] = assistantMessage(4, 1, [{ type: 'text', text: 'y'.repeat(5000) }])
  const out = foldEvents(events, 12, cfg(), { sessionId: 's1' })
  const line = out.markdown.split('\n').find(l => l.startsWith('助手：'))
  assert.ok(line.length <= '助手：'.length + 1500, `line length ${line.length}`)
  assert.match(line, /…$/)
})

test('returns emptyRange when the cut contains no complete turn', () => {
  const out = foldEvents(twoTurns(), 6, cfg(), { sessionId: 's1' })
  assert.equal(out.emptyRange, true)
  assert.equal(out.markdown, '')
})

test('counts events that belong to no turn', () => {
  const events = [
    userMessage(1, '游离消息'),
    ...twoTurns().map(item => ({ ...item, seq: item.seq + 1 })),
  ]
  const out = foldEvents(events, 13, cfg(), { sessionId: 's1' })
  assert.equal(out.stats.strayEvents, 1)
})

test('dedupes involved files and classifies read+write', () => {
  const events = twoTurns()
  events.push(
    event(13, 'turn/start', { turn: 3 }),
    toolCall(14, 3, 'c3', 'Edit', '{"file_path":"F:\\\\repo\\\\src\\\\auth.ts"}'),
    toolResult(15, 3, 'c3', 'ok'),
    event(16, 'turn/end', { turn: 3, reason: { kind: 'completed' } }),
  )
  const out = foldEvents(events, 16, cfg(), { sessionId: 's1' })
  assert.match(out.markdown, /- F:\\repo\\src\\auth\.ts（读\+写，第 3 轮）/)
  const files = out.files.filter(file => file.path === 'F:\\repo\\src\\auth.ts')
  assert.equal(files.length, 1)
  assert.equal(files[0].kind, 'readwrite')
})

test('pairs parallel tool results by callId when they arrive out of order', () => {
  const events = [
    event(1, 'turn/start', { turn: 1 }),
    userMessage(2, '并行读两个文件'),
    toolCall(3, 1, 'a', 'Read', '{"file_path":"F:/repo/a.ts"}'),
    toolCall(4, 1, 'b', 'Read', '{"file_path":"F:/repo/b.ts"}'),
    toolResult(5, 1, 'b', 'BBBB'),
    toolResult(6, 1, 'a', 'AAAA'),
    event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const out = foldEvents(events, 7, cfg(), { sessionId: 's1' })
  const lines = out.markdown.split('\n').filter(line => line.startsWith('- Read('))
  assert.equal(lines.length, 2)
  assert.match(lines[0], /a\.ts"\) → ok：AAAA/)
  assert.match(lines[1], /b\.ts"\) → ok：BBBB/)
})

test('marks a tool result whose call is missing as unmatched', () => {
  const events = [
    event(1, 'turn/start', { turn: 1 }),
    userMessage(2, '窗口外的调用只剩结果'),
    toolResult(3, 1, 'ghost', 'orphan text'),
    event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const out = foldEvents(events, 4, cfg(), { sessionId: 's1' })
  assert.match(out.markdown, /- （未匹配的工具结果） → ok：orphan text/)
})

test('reports truncated when only a single message is cut', () => {
  const events = [
    event(1, 'turn/start', { turn: 1 }),
    userMessage(2, 'x'.repeat(5000)),
    event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  // 预算充裕，唯一的截断来自单条消息的 4000 字符上限。
  const out = foldEvents(events, 3, cfg({ maxDigestChars: 100000 }), { sessionId: 's1' })
  assert.equal(out.stats.truncated, true)
  assert.match(out.markdown, /（文本已截断）/)
})

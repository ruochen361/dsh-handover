/**
 * Definition-time smoke test for the client half.
 *
 * The bundle is plain ESM that calls `window.__ModuleLoader__.load(...)` on
 * evaluation; there is no build step to catch typos. Here we stub the module
 * loader, React, and the Cordis client context, then check that the factory and
 * `apply` wire the slot, the locale namespace, and the disposer correctly —
 * without a browser or a live Host.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const react = {
  createElement: (...args) => ({ type: 'element', args }),
  Fragment: Symbol('react.fragment'),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (callback) => callback,
}

let entry

globalThis.window = {
  __ModuleLoader__: {
    load(candidate) {
      entry = candidate
    },
  },
}

const module = await import('../client.js')
void module

/** Stateful hook runtime for exercising the handover button and both dialogs. */
function createPickerHarness() {
  let states = []
  let refs = []
  let stateIndex = 0
  let refIndex = 0
  let rerender = () => {}
  const hooks = {
    Fragment: Symbol('react.fragment'),
    createElement: (...args) => ({ type: 'element', args }),
    useState(initial) {
      const index = stateIndex
      stateIndex += 1
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (next) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next
        rerender()
      }]
    },
    useRef(initial) {
      const index = refIndex
      refIndex += 1
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect() {},
  }

  const registrations = []
  const dictionaries = []
  const calls = { order: [], connectArgs: [], drafts: [], fetch: [] }
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, dictionary) {
        dictionaries.push(dictionary)
      },
      bind() {
        const dictionary = dictionaries.at(-1)?.zh ?? {}
        return (key) => dictionary[key] ?? key
      },
    },
    effect(setup) {
      return setup()
    },
    uiWorkspace: {
      connectWorkspace: async (...args) => {
        calls.order.push('connect')
        calls.connectArgs.push(args)
        return 'new-session'
      },
      openSession: () => {
        calls.order.push('open')
      },
    },
    sessions: {
      retain: (sessionId) => {
        calls.order.push('retain')
        return {
          ready: Promise.resolve(),
          binding: { sessionId },
          release: () => calls.order.push('release'),
        }
      },
    },
    conversation: {
      input: {
        requestDraftInitialization: (binding, options) => {
          calls.order.push('draft')
          calls.drafts.push(options)
          return 'applied'
        },
      },
    },
  }
  ctx.ctx = ctx
  const plugin = entry.factory((name) => {
    if (name === 'react') return hooks
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)
  const Comp = registrations.find(candidate => candidate.name === 'conversation.chat.turnTail').component
  const rootProps = {
    sessionId: 's1',
    seq: 42,
    turn: { turn: 7, end: { seq: 42 }, status: 'closed' },
    useWorkspaces: () => [{ workspaceId: 'w1', sessionIds: [rootProps.sessionId] }],
  }
  const originalFetch = globalThis.fetch

  function render() {
    stateIndex = 0
    refIndex = 0
    const nodes = []
    const interpret = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const item of node) interpret(item)
        return
      }
      if (node.type !== 'element') return
      const [tag, props, ...children] = node.args
      if (typeof tag === 'function') {
        interpret(tag(props ?? {}))
        return
      }
      nodes.push({ tag, props: props ?? {}, children })
      for (const child of children) interpret(child)
    }
    interpret(hooks.createElement(Comp, rootProps))
    return nodes
  }
  rerender = render

  return {
    rootProps,
    calls,
    dictionaries,
    reset(next = {}) {
      Object.assign(rootProps, next)
      states = []
      refs = []
      stateIndex = 0
      refIndex = 0
      return render()
    },
    render,
    setFetch(handler) {
      globalThis.fetch = async (url, options = {}) => {
        const method = options.method ?? 'GET'
        calls.fetch.push({
          url,
          method,
          body: typeof options.body === 'string' ? JSON.parse(options.body) : undefined,
        })
        return handler(url, options)
      }
    },
    restoreFetch() {
      globalThis.fetch = originalFetch
    },
  }
}

test('registers the module with the client loader', () => {
  assert.equal(entry?.id, 'dsh-handover')
  assert.equal(typeof entry?.factory, 'function')
})

test('factory declares its services and exposes apply', () => {
  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })

  assert.deepEqual(plugin.inject, ['slots', 'uiWorkspace', 'locale', 'sessions', 'conversation'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers one ordered slot and a locale namespace', () => {
  const registrations = []
  const locales = []
  const effects = []
  const injectedHosts = []

  const ctx = {
    slots: {
      inject(host, callback) {
        injectedHosts.push(host)
        return callback(host)
      },
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries })
      },
      bind() {
        const dictionaries = locales.at(-1)?.dictionaries ?? {}
        return (key) => dictionaries.zh?.[key] ?? dictionaries.en?.[key] ?? key
      },
    },
    effect(setup) {
      effects.push(setup)
      return setup()
    },
  }

  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })

  plugin.apply(ctx)

  assert.deepEqual(injectedHosts, ['conversation.chat.turnTail', 'plugins.bundle.config'])
  assert.equal(registrations.length, 2)

  const slot = registrations.find(candidate => candidate.name === 'conversation.chat.turnTail')
  assert.equal(slot.name, 'conversation.chat.turnTail')
  assert.equal(slot.id, 'dsh-handover')
  assert.equal(slot.order, 50)
  assert.equal(typeof slot.component, 'function')
  assert.equal(typeof slot.label, 'function')
  assert.equal(slot.label(), '交接')

  // 插件页不自动渲染配置表单，bundle 页的配置槽由插件自己注册。
  const configSlot = registrations.find(candidate => candidate.name === 'plugins.bundle.config')
  assert.equal(configSlot.key, 'dsh-handover')
  assert.equal(typeof configSlot.component, 'function')

  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, 'dsh-handover')
  assert.equal(typeof locales[0].dictionaries.zh.title, 'string')
  assert.equal(typeof locales[0].dictionaries.en.title, 'string')

  assert.equal(effects.length, 1)
  assert.equal(typeof effects[0], 'function')
  assert.equal(typeof effects[0](), 'function')
})

test('locale dictionaries cover cancellation, open-timeout, and picker copy', () => {
  const locales = []
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register: () => () => {},
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push(dictionaries)
      },
      bind() {
        return (key) => key
      },
    },
    effect(setup) {
      return setup()
    },
  }

  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)

  const dictionaries = locales.at(-1)
  for (const key of [
    'errorCancelled',
    'errorOpenTimeout',
    'errorNoWorkspace',
    'errorDraftBlocked',
    'pickTitle',
    'pickIntro',
    'pickLabel',
    'pickPlaceholder',
    'pickHint',
    'pickHintCapped',
    'pickInvalid',
    'pickAll',
    'pickAllCapped',
    'pickDefault',
    'pickCancel',
    'pickConfirm',
    'pickPresetLabel',
    'pickPresetDefault',
    'pickPresetHint',
    'pickPresetsLoading',
    'pickPresetsEmpty',
    'pickPresetsFailed',
    'pickPresetsRetry',
    'pickPresetBroken',
  ]) {
    assert.equal(typeof dictionaries.zh[key], 'string', `zh.${key}`)
    assert.equal(typeof dictionaries.en[key], 'string', `en.${key}`)
  }
  assert.match(dictionaries.zh.pickAllCapped, /\{max\}/)
  assert.match(dictionaries.en.pickAllCapped, /\{max\}/)
  assert.match(dictionaries.zh.pickHintCapped, /\{available\}/)
  assert.match(dictionaries.zh.pickPresetBroken, /\{name\}/)
  assert.match(dictionaries.en.pickPresetBroken, /\{name\}/)
})

test('en dictionary is fully translated and covers every zh key', () => {
  const dictionaries = []
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register: () => () => {},
    },
    locale: {
      register(namespace, value) {
        dictionaries.push(value)
      },
      bind() {
        return (key) => key
      },
    },
    effect(setup) {
      return setup()
    },
  }

  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)

  const { zh, en } = dictionaries.at(-1)
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())

  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof value, 'string', `en.${key}`)
    assert.ok(value.length > 0, `en.${key} is empty`)
    // 没翻译的条目会以中文原样留在 en 里，按钮在英文界面下会突然说中文。
    assert.ok(!/[\u3400-\u9fff]/.test(value), `en.${key} still carries Chinese text: ${value}`)
  }
})

test('bundle config page renders from the owner-supplied form state', () => {
  const registrations = []
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register() {},
      bind() {
        return (key) => key
      },
    },
    effect(setup) {
      return setup()
    },
  }

  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)

  const Comp = registrations.find(candidate => candidate.name === 'plugins.bundle.config').component
  const form = {
    state: {
      status: 'ready',
      writable: true,
      revision: 3,
      value: {
        windowTurns: 12,
        maxDigestChars: 30000,
        maxOutputTokens: 8192,
        timeoutMs: 90000,
        maxBodyBytes: 65536,
        draftMode: 'append',
        language: 'auto',
      },
    },
    mutate: async () => true,
  }

  // summary 视图只给官方卡片用，这里不画表单。
  assert.equal(Comp({ view: 'summary', form }), null)
  const tree = Comp({ view: 'page', form })
  assert.equal(tree.type, 'element')
  assert.equal(tree.args[0], 'form')
  const children = tree.args.slice(2)
  // 7 个字段 + 标题、说明、按钮行
  assert.ok(children.length >= 10)
  // 扁平化后应能数到 5 个 number input 与 2 个 select
  const flattened = []
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node && node.type === 'element') {
      flattened.push(node)
      for (const child of node.args.slice(2)) walk(child)
    }
  }
  walk(children)
  assert.equal(flattened.filter(node => node.args[0] === 'input').length, 5)
  assert.equal(flattened.filter(node => node.args[0] === 'select').length, 2)

  // 配置不可用时给出提示而不是抛错。
  const unavailable = Comp({ view: 'page', form: { ...form, state: { ...form.state, status: 'unavailable' } } })
  assert.equal(unavailable.type, 'element')
})

test('bundle config page falls back to the configForms service when the page passes no form', () => {
  const registrations = []
  const snapshot = {
    status: 'ready',
    writable: true,
    revision: 7,
    value: { windowTurns: 8, draftMode: 'keep', language: 'zh' },
  }
  const controller = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    mutate: async () => true,
  }
  const ctx = {
    reflect: { get: (name) => (name === 'configForms' ? { get: (id) => (id === 'dsh-handover' ? controller : undefined) } : undefined) },
    slots: {
      inject: (host, callback) => callback(host),
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register() {},
      bind() {
        return (key) => key
      },
    },
    effect(setup) {
      return setup()
    },
  }

  const plugin = entry.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)

  const Comp = registrations.find(candidate => candidate.name === 'plugins.bundle.config').component
  // bundle 页只传 view，没有 form —— 组件应自己向 configForms 服务取。
  const tree = Comp({ view: 'page' })
  assert.equal(tree.type, 'element')
  assert.equal(tree.args[0], 'form')

  // 服务里没有这个命名空间时只给提示，不抛错。
  const emptyCtx = { ...ctx, reflect: { get: () => undefined } }
  plugin.apply(emptyCtx)
  const EmptyComp = registrations.find(candidate => candidate.name === 'plugins.bundle.config').component
  const missing = EmptyComp({ view: 'page' })
  assert.equal(missing.type, 'element')
  assert.notEqual(missing.args[0], 'form')
})

test('clicking handover opens the turn picker and sends the chosen windowTurns', async () => {
  // The plain `react` stub above cannot re-render after setState. This test
  // needs a small stateful hook runtime so the dialog and its confirm button
  // can actually be rendered and clicked.
  const hooks = {
    Fragment: Symbol('react.fragment'),
    createElement: (...args) => ({ type: 'element', args }),
    useState(initial) {
      const index = stateIndex
      stateIndex += 1
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (next) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next
        rerender()
      }]
    },
    useRef(initial) {
      const index = refIndex
      refIndex += 1
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useEffect() {},
  }

  const registrations = []
  const order = []
  const drafts = []
  let failOpen = false
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register() {},
      bind() {
        const dictionary = {
          pickAllCapped: '最近 {max} 轮',
          pickHintCapped: '当前已有 {available} 个完整回合；单次最多折叠 {max} 轮。',
          previewModel: '模型：{name}',
          previewMissing: '素材未提及：{sections}',
          previewGaps: '写入前自检：{sections} 还没有正文',
          previewGapsOk: '六段齐全，可以写入新会话。',
        }
        return (key) => dictionary[key] ?? key
      },
    },
    effect(setup) {
      return setup()
    },
    uiWorkspace: {
      connectWorkspace: async () => {
        order.push('connect')
        return 'new-session'
      },
      openSession: () => {
        order.push('open')
        if (failOpen) throw new Error('open failed')
      },
    },
    sessions: {
      retain: (sessionId) => {
        order.push('retain')
        return {
          ready: Promise.resolve(),
          binding: { sessionId },
          release: () => order.push('release'),
        }
      },
    },
    conversation: {
      input: {
        requestDraftInitialization: (binding, options) => {
          order.push('draft')
          drafts.push(options)
          return 'applied'
        },
      },
    },
  }
  ctx.ctx = ctx

  const plugin = entry.factory((name) => {
    if (name === 'react') return hooks
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)

  const Comp = registrations.find(candidate => candidate.name === 'conversation.chat.turnTail').component
  const rootProps = {
    sessionId: 's1',
    seq: 42,
    turn: { turn: 7, end: { seq: 42 }, status: 'closed' },
    // 走真实的 WorkspaceBridge 分派；返回当前 session 所属的 workspace。
    useWorkspaces: () => [{ workspaceId: 'w1', sessionIds: [rootProps.sessionId] }],
  }

  let states = []
  let refs = []
  let stateIndex = 0
  let refIndex = 0
  let rerender = () => {}

  function render() {
    stateIndex = 0
    refIndex = 0
    const nodes = []
    const interpret = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const item of node) interpret(item)
        return
      }
      if (node.type !== 'element') return
      const [tag, props, ...children] = node.args
      if (typeof tag === 'function') {
        interpret(tag(props ?? {}))
        return
      }
      nodes.push({ tag, props: props ?? {}, children })
      for (const child of children) interpret(child)
    }
    interpret(hooks.createElement(Comp, rootProps))
    return nodes
  }
  rerender = render

  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    if (url === '/dsh-handover/presets' && (options.method ?? 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [] }) }
    }
    calls.push({ url, body: JSON.parse(options.body) })
    return {
      ok: false,
      status: 502,
      json: async () => ({ ok: false, code: 'llm-failed', message: 'stub' }),
    }
  }
  try {
  let nodes = render()
  const trigger = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined)
  assert.ok(trigger, 'the turn-tail button should render')
  assert.notEqual(trigger.props.disabled, true)
  trigger.props.onClick()
  nodes = render()

  const dialog = nodes.find(node => node.props.role === 'dialog')
  assert.ok(dialog, 'clicking the button should open the picker dialog')
  const input = nodes.find(node => node.tag === 'input' && node.props.type === 'number')
  assert.ok(input, 'the picker should expose a number input')
  input.props.onChange({ target: { value: '3' } })
  nodes = render()

    const confirm = nodes.find(node => node.tag === 'button' && node.children.includes('pickConfirm'))
    assert.ok(confirm, 'the picker should expose a confirm button')
    confirm.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/dsh-handover/generate')
    assert.equal(calls[0].body.sessionId, 's1')
    assert.equal(calls[0].body.endSeq, 42)
    assert.equal(calls[0].body.windowTurns, 3)
    assert.equal(Object.hasOwn(calls[0].body, 'agentPreset'), false)

    // 非法轮数只做行内提示，不关闭弹窗、不发请求。
    nodes = render()
    const triggerAgain = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined)
    assert.ok(triggerAgain)
    triggerAgain.props.onClick()
    nodes = render()
    const invalidInput = nodes.find(node => node.tag === 'input' && node.props.type === 'number')
    invalidInput.props.onChange({ target: { value: '0' } })
    nodes = render()
    const invalidConfirm = nodes.find(node => node.tag === 'button' && node.children.includes('pickConfirm'))
    invalidConfirm.props.onClick()
    nodes = render()
    assert.equal(calls.length, 1, 'an invalid turn count must not call the host')
    assert.ok(nodes.find(node => node.props.role === 'dialog'), 'the dialog stays open for correction')

    // 超过 100 回合时不能把上限写成「全部」：应显示「最近 100 轮」并说明上限。
    rootProps.turn = { turn: 150, end: { seq: 42 }, status: 'closed' }
    nodes = render()
    const cappedInput = nodes.find(node => node.tag === 'input' && node.props.type === 'number')
    cappedInput.props.onChange({ target: { value: '3' } })
    nodes = render()
    const cappedChip = nodes.find(node => node.tag === 'button' && node.children.join('') === '最近 100 轮')
    assert.ok(cappedChip, 'a session above the cap should render the recent-max chip')
    assert.equal(cappedChip.props.title, '最近 100 轮')
    assert.equal(
      nodes.some(node => node.tag === 'button' && node.children.join('') === 'pickAll · 100'),
      false,
      'the capped chip must not claim all turns',
    )
    const cappedHint = nodes.find(node => node.props.id === 'dsh-handover-pick-hint')
    assert.equal(cappedHint.children.join(''), '当前已有 150 个完整回合；单次最多折叠 100 轮。')

    // F1：成功路径先停在预览层——不建会话、不 retain、不导航。
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        prompt: '## 目标\n\n任务',
        model: { provider: 'demo', model: 'demo-model' },
        stats: { turns: 2, elapsedMs: 1200 },
        missing: ['## 验收标准'],
        draft: { mode: 'append' },
      }),
    })
    const copied = []
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value) => { copied.push(value) } },
    })
    rootProps.sessionId = 's2'
    rootProps.seq = 43
    rootProps.turn = { turn: 8, end: { seq: 43 }, status: 'closed' }
    rootProps.workspaces = [{ workspaceId: 'w1', sessionIds: ['s2'] }]
    states = []
    refs = []
    stateIndex = 0
    refIndex = 0
    nodes = render()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = render()
    nodes.find(node => node.tag === 'button' && node.children.includes('pickConfirm')).props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    nodes = render()
    assert.deepEqual(order, [], 'success must not touch sessions before the user confirms the preview')
    const previewDialog = nodes.find(
      node => node.props.role === 'dialog' && node.props['data-dsh-handover-preview'] === 'true',
    )
    assert.ok(previewDialog, 'generation success opens the preview dialog')
    let editor = nodes.find(node => node.tag === 'textarea' && node.props['data-dsh-handover-editor'] === 'true')
    assert.ok(editor, 'the preview must expose an editable textarea')
    assert.equal(editor.props.value, '## 目标\n\n任务')
    const modelLine = nodes.find(node => node.props['data-dsh-handover-model'] === 'true')
    assert.ok(modelLine, 'the preview shows which model wrote the brief')
    assert.ok(modelLine.children.join('').includes('demo / demo-model'))
    assert.ok(nodes.find(node => node.props['data-dsh-handover-missing'] === 'true'))
    assert.ok(nodes.find(node => node.props['data-dsh-handover-stats'] === 'true'))
    assert.ok(nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write'))
    // F2：写入前自检——只列有缺口的小节，有正文的「目标」不算缺口。
    const gapsAtFirst = nodes.find(node => node.props['data-dsh-handover-gaps'] === 'true')
    assert.ok(gapsAtFirst, 'a partial brief must show the pre-write gap warning')
    const gapsText = gapsAtFirst.children.join('')
    for (const name of ['已完成', '未完成', '关键文件与位置', '约束与偏好', '验收标准']) {
      assert.ok(gapsText.includes(name), `the gap warning should list ${name} (got: ${JSON.stringify(gapsText)})`)
    }
    assert.equal(gapsText.includes('目标'), false, 'a section with content is not a gap')

    // 预览里编辑：草稿写入的是编辑后的文本；复制的是当前编辑后的文本。
    editor.props.onChange({ target: { value: '## 目标\n\n改过的任务' } })
    nodes = render()
    editor = nodes.find(node => node.tag === 'textarea')
    assert.equal(editor.props.value, '## 目标\n\n改过的任务')
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'copy').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    nodes = render()
    assert.deepEqual(copied, ['## 目标\n\n改过的任务'])
    assert.ok(nodes.find(node => node.props['data-dsh-handover-copied'] === 'ok'))

    // 取消预览：不建会话、不产生 blank，按钮回到可再次交接。
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'cancel').props.onClick()
    nodes = render()
    assert.equal(nodes.some(node => node.props.role === 'dialog'), false)
    assert.deepEqual(order, [])
    const afterCancel = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined)
    assert.notEqual(afterCancel.props.disabled, true)

    // 再次生成：清空内容时不能写入；确认后写进去的是编辑后的文本。
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = render()
    nodes.find(node => node.tag === 'button' && node.children.includes('pickConfirm')).props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    nodes = render()
    nodes.find(node => node.tag === 'textarea').props.onChange({ target: { value: '   ' } })
    nodes = render()
    let writeButton = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write')
    assert.equal(writeButton.props.disabled, true, 'an empty brief must not be written')
    assert.ok(nodes.find(node => node.props['data-dsh-handover-empty'] === 'true'))
    assert.equal(
      nodes.some(node => node.props['data-dsh-handover-gaps'] !== undefined),
      false,
      'an empty editor shows the empty warning, not a gap list',
    )
    nodes.find(node => node.tag === 'textarea').props.onChange({ target: { value: '## 目标\n\n改过的任务' } })
    nodes = render()
    // 补成六段后：仍是「（未提及）」的小节继续标黄，填上正文后才显示齐全。
    const partialFullBrief = [
      '## 目标', '', '把预览层做出来',
      '', '## 已完成', '', '生成成功停在预览',
      '', '## 未完成', '', '（未提及）',
      '', '## 关键文件与位置', '', 'client.js',
      '', '## 约束与偏好', '', '不自动发送',
      '', '## 验收标准', '', 'npm test 全绿',
    ].join('\n')
    nodes.find(node => node.tag === 'textarea').props.onChange({ target: { value: partialFullBrief } })
    nodes = render()
    const placeholderGap = nodes.find(node => node.props['data-dsh-handover-gaps'] === 'true')
    assert.ok(placeholderGap, 'a section left as the placeholder must still be flagged')
    assert.ok(placeholderGap.children.join('').includes('未完成'))
    assert.equal(placeholderGap.children.join('').includes('验收标准'), false)
    const filledBrief = partialFullBrief.replace('（未提及）', '真机验收待做')
    nodes.find(node => node.tag === 'textarea').props.onChange({ target: { value: filledBrief } })
    nodes = render()
    assert.ok(nodes.find(node => node.props['data-dsh-handover-gaps'] === 'none'), 'a complete brief passes the gap check')
    assert.equal(nodes.some(node => node.props['data-dsh-handover-gaps'] === 'true'), false)
    nodes.find(node => node.tag === 'textarea').props.onChange({ target: { value: '## 目标\n\n改过的任务' } })
    nodes = render()
    writeButton = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write')
    assert.equal(writeButton.props.disabled, false)
    // 连点两次只建一个会话、只写一次草稿。
    writeButton.props.onClick()
    writeButton.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.deepEqual(order, ['connect', 'retain', 'draft', 'open', 'release'])
    assert.equal(drafts.length, 1, 'a double click must not write two briefs')
    assert.equal(drafts[0].prompt, '## 目标\n\n改过的任务')
    assert.equal(drafts[0].whenDraftExists, 'append')
    nodes = render()
    const doneButton = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined)
    assert.equal(doneButton.props['data-dsh-handover'], 'done')
    assert.equal(nodes.some(node => node.props.role === 'dialog'), false)

    // openSession 抛错时不能留下 handed 标记；重挂载后应仍是可交接状态。
    order.length = 0
    drafts.length = 0
    failOpen = true
    rootProps.sessionId = 's3'
    rootProps.seq = 44
    rootProps.turn = { turn: 9, end: { seq: 44 }, status: 'closed' }
    rootProps.workspaces = [{ workspaceId: 'w1', sessionIds: ['s3'] }]
    states = []
    refs = []
    stateIndex = 0
    refIndex = 0
    nodes = render()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = render()
    nodes.find(node => node.tag === 'button' && node.children.includes('pickConfirm')).props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    nodes = render()
    assert.deepEqual(order, [])
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.deepEqual(order, ['connect', 'retain', 'draft', 'open', 'release'])
    states = []
    refs = []
    stateIndex = 0
    refIndex = 0
    nodes = render()
    const afterFailure = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined)
    assert.equal(afterFailure.props['data-dsh-handover'], 'idle')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('save separates an aborted request from a network failure', async () => {
  let states = []
  let stateIndex = 0
  let rerender = () => {}
  const hooks = {
    Fragment: Symbol('react.fragment'),
    createElement: (...args) => ({ type: 'element', args }),
    useState(initial) {
      const index = stateIndex
      stateIndex += 1
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (next) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next
        rerender()
      }]
    },
    useEffect() {},
  }

  const registrations = []
  const dictionaries = []
  const ctx = {
    slots: {
      inject: (host, callback) => callback(host),
      register(definition, component) {
        registrations.push({ ...definition, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, dictionary) {
        dictionaries.push(dictionary)
      },
      bind() {
        const dictionary = dictionaries.at(-1)?.zh ?? {}
        return (key) => dictionary[key] ?? key
      },
    },
    effect(setup) {
      return setup()
    },
  }
  const plugin = entry.factory((name) => {
    if (name === 'react') return hooks
    throw new Error(`unexpected require: ${name}`)
  })
  plugin.apply(ctx)
  const Comp = registrations.find(candidate => candidate.name === 'plugins.bundle.config').component
  const zh = dictionaries.at(-1)?.zh ?? {}
  const en = dictionaries.at(-1)?.en ?? {}
  const values = {
    windowTurns: '12',
    maxDigestChars: '30000',
    maxOutputTokens: '8192',
    timeoutMs: '90000',
    maxBodyBytes: '65536',
    draftMode: 'append',
    language: 'auto',
  }
  const form = {
    state: {
      status: 'ready',
      writable: true,
      revision: 1,
      value: {
        windowTurns: 12,
        maxDigestChars: 30000,
        maxOutputTokens: 8192,
        timeoutMs: 90000,
        maxBodyBytes: 65536,
        draftMode: 'append',
        language: 'auto',
      },
    },
    mutate: async () => true,
  }
  let tree
  const render = () => {
    stateIndex = 0
    tree = Comp({ view: 'page', form })
    return tree
  }
  rerender = render
  const findText = (node, value) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findText(item, value)
        if (found) return found
      }
      return null
    }
    if (!node || typeof node !== 'object' || node.type !== 'element') return null
    const children = node.args.slice(2)
    if (children.includes(value)) return node
    for (const child of children) {
      const found = findText(child, value)
      if (found) return found
    }
    return null
  }

  const originalFetch = globalThis.fetch
  const originalFormData = globalThis.FormData
  globalThis.FormData = class {
    get(key) {
      return values[key]
    }
  }
  try {
    render()
    assert.equal(tree.args[0], 'form')

    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    await tree.args[1].onSubmit({ preventDefault() {}, currentTarget: {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(findText(render(), zh.cfgFailed), 'network failures should be reported as failed')
    assert.equal(findText(tree, zh.cfgTimeout), null)

    states = []
    stateIndex = 0
    render()
    globalThis.fetch = async () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    }
    await tree.args[1].onSubmit({ preventDefault() {}, currentTarget: {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(findText(render(), zh.cfgTimeout), 'AbortError should be reported as a timeout')
    assert.equal(findText(tree, zh.cfgFailed), null)

    assert.ok(!zh.cfgTimeout.includes('诊断日志'))
    assert.ok(!en.cfgTimeout.includes('diagnostic'))
  } finally {
    globalThis.fetch = originalFetch
    globalThis.FormData = originalFormData
  }
})

test('loads presets, disables broken choices, and carries the selected preset through preview to connectWorkspace', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  let releaseFirstPresets
  let releaseSecondPresets
  const firstGate = new Promise((resolve) => {
    releaseFirstPresets = resolve
  })
  const secondGate = new Promise((resolve) => {
    releaseSecondPresets = resolve
  })
  let presetRequests = 0
  harness.setFetch(async (url, options = {}) => {
    if (url === '/dsh-handover/presets') {
      assert.equal(options.method ?? 'GET', 'GET')
      presetRequests += 1
      return presetRequests === 1 ? firstGate : secondGate
    }
    assert.equal(url, '/dsh-handover/generate')
    assert.equal(options.method, 'POST')
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        prompt: '## 目标\n\n任务',
        model: { provider: 'demo', model: 'demo-model' },
        stats: { turns: 1, elapsedMs: 10 },
        missing: [],
        draft: { mode: 'append' },
      }),
    }
  })
  try {
    let nodes = harness.reset()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = harness.render()
    let select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.ok(select, 'the picker should expose a preset select')
    assert.equal(select.props.value, '')
    assert.equal(select.props.disabled, true, 'the select stays disabled while the roster is loading')
    assert.ok(nodes.some(node => node.tag === 'option' && node.children.includes(zh.pickPresetsLoading)))

    // Closing and reopening invalidates the first pending roster response.
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickCancel)).props.onClick()
    nodes = harness.render()
    assert.equal(nodes.some(node => node.props.role === 'dialog'), false)
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = harness.render()
    select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.equal(select.props.disabled, true)
    assert.equal(presetRequests, 2)

    releaseSecondPresets({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        presets: [
          { id: 'coding', name: '编程', description: '写代码', order: 20 },
          { id: 'bare', order: 30 },
          { id: 'research', name: '研究', description: '调研并给出结论', order: 10 },
          { id: 'broken', name: '损坏', order: 15, broken: 'preset tool failed to activate' },
        ],
      }),
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    releaseFirstPresets({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, presets: [{ id: 'stale', name: '过期列表', order: 1 }] }),
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.equal(select.props.disabled, false)
    const options = nodes.filter(
      node => node.tag === 'option' && node.props['data-dsh-handover-preset-option'] === 'true',
    )
    assert.deepEqual(
      options.map(option => option.props.value),
      ['', 'research', 'broken', 'coding', 'bare'],
      'presets should be ordered by order and the stale response must be ignored',
    )
    assert.equal(options[0].children.join(''), zh.pickPresetDefault)
    assert.equal(options[1].children.join(''), '研究')
    assert.notEqual(options[1].props.disabled, true)
    assert.equal(options[2].props.disabled, true, 'a broken preset must not be selectable')
    assert.equal(options[2].children.join(''), '损坏（不可用）')
    assert.equal(options[4].children.join(''), 'bare', 'a missing name falls back to the id')

    select.props.onChange({ target: { value: 'research' } })
    nodes = harness.render()
    select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.equal(select.props.value, 'research')
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()

    const generate = harness.calls.fetch.find(call => call.method === 'POST')
    assert.deepEqual(generate.body, { sessionId: 's1', endSeq: 42 })
    assert.equal(Object.hasOwn(generate.body, 'agentPreset'), false)
    assert.ok(nodes.find(node => node.props.role === 'dialog' && node.props['data-dsh-handover-preview'] === 'true'))
    const write = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write')
    assert.ok(write)
    write.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))

    assert.deepEqual(harness.calls.connectArgs, [['w1', { agentPreset: 'research' }]])
    assert.equal(harness.calls.drafts.length, 1)
    assert.deepEqual(harness.calls.order, ['connect', 'retain', 'draft', 'open', 'release'])
  } finally {
    harness.restoreFetch()
  }
})

// F4: 跨 workspace 交接 —— 列表来自标准 props，默认当前会话所在 workspace。
const f4WorkspaceList = () => [
  { workspaceId: 'w1', title: 'A 项目', path: 'C:\\work\\a', sessionIds: ['s1'] },
  { workspaceId: 'w2', title: 'B 项目', path: 'C:\\work\\b', sessionIds: [] },
  {
    workspaceId: 'w3',
    title: 'default-workspace',
    path: 'C:\\Users\\demo\\Documents\\deepseek-harness\\default-workspace',
    sessionIds: ['s9'],
  },
]

const f4GeneratePayload = () => ({
  ok: true,
  prompt: '## 目标\n\n任务',
  model: { provider: 'demo', model: 'demo-model' },
  stats: { turns: 1, elapsedMs: 10 },
  missing: [],
  draft: { mode: 'append' },
})

function f4ClickHandover(nodes) {
  nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
}

test('lists every workspace, defaults to the session workspace, and connects to a chosen workspace without touching the generate request', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  harness.rootProps.useWorkspaces = f4WorkspaceList
  harness.setFetch(async (url, options = {}) => {
    if (url === '/dsh-handover/presets') {
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [] }) }
    }
    assert.equal(url, '/dsh-handover/generate')
    assert.equal(options.method, 'POST')
    return { ok: true, status: 200, json: async () => f4GeneratePayload() }
  })
  try {
    let nodes = harness.reset()
    f4ClickHandover(nodes)
    nodes = harness.render()
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    let select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
    assert.ok(select, 'the picker should expose a workspace select')
    assert.equal(select.props.value, 'w1', 'the workspace that owns the session must be the default')
    assert.equal(select.props.disabled, false)
    const options = nodes.filter(
      node => node.tag === 'option' && node.props['data-dsh-handover-workspace-option'] === 'true',
    )
    assert.deepEqual(
      options.map(option => option.props.value),
      ['w1', 'w2', 'w3'],
      'every workspace must be listed — an empty sessionIds list must not hide a target',
    )
    assert.equal(options[0].children.join(''), 'A 项目')
    assert.equal(options[1].children.join(''), 'B 项目')
    assert.equal(options[2].children.join(''), zh.pickWorkspaceDefault, 'the sentinel default title is localized')
    assert.equal(options[0].props.title, 'C:\\work\\a')

    // 选到还没有任何会话的 B 项目
    select.props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
    assert.equal(select.props.value, 'w2')
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()

    const generate = harness.calls.fetch.find(call => call.method === 'POST')
    assert.deepEqual(generate.body, { sessionId: 's1', endSeq: 42 }, 'the F4 target must not enter the generate request')
    assert.equal(Object.hasOwn(generate.body, 'workspaceId'), false)
    const target = nodes.find(node => node.props['data-dsh-handover-target-workspace'] === 'true')
    assert.ok(target, 'the preview must show where the draft will go')
    assert.deepEqual(target.children, [zh.previewTarget.replace('{name}', 'B 项目')])

    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.deepEqual(harness.calls.connectArgs, [['w2']], 'the chosen workspace id is the first connectWorkspace argument')
    assert.equal(harness.calls.drafts.length, 1)
    assert.deepEqual(harness.calls.order, ['connect', 'retain', 'draft', 'open', 'release'])
  } finally {
    harness.restoreFetch()
  }
})

test('a cross-workspace target and a preset travel together to connectWorkspace', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  harness.rootProps.useWorkspaces = f4WorkspaceList
  harness.setFetch(async (url) => {
    if (url === '/dsh-handover/presets') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, presets: [{ id: 'research', name: '研究', order: 1 }] }),
      }
    }
    assert.equal(url, '/dsh-handover/generate')
    return { ok: true, status: 200, json: async () => f4GeneratePayload() }
  })
  try {
    let nodes = harness.reset()
    f4ClickHandover(nodes)
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    const workspaceSelect = nodes.find(
      node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true',
    )
    const presetSelect = nodes.find(
      node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true',
    )
    workspaceSelect.props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
      .props.onChange({ target: { value: 'research' } })
    nodes = harness.render()
    assert.equal(
      nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true').props.value,
      'w2',
    )
    assert.equal(
      nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true').props.value,
      'research',
    )
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    const generate = harness.calls.fetch.find(call => call.method === 'POST')
    assert.deepEqual(generate.body, { sessionId: 's1', endSeq: 42 })
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.deepEqual(harness.calls.connectArgs, [['w2', { agentPreset: 'research' }]])
    assert.deepEqual(harness.calls.order, ['connect', 'retain', 'draft', 'open', 'release'])
  } finally {
    harness.restoreFetch()
  }
})

test('closing the picker or the preview discards the workspace choice and reopening starts from the current workspace', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  harness.rootProps.useWorkspaces = f4WorkspaceList
  harness.setFetch(async (url) => {
    if (url === '/dsh-handover/presets') {
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [] }) }
    }
    assert.equal(url, '/dsh-handover/generate')
    return { ok: true, status: 200, json: async () => f4GeneratePayload() }
  })
  try {
    let nodes = harness.reset()
    f4ClickHandover(nodes)
    nodes = harness.render()
    nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
      .props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickCancel)).props.onClick()
    nodes = harness.render()
    assert.equal(nodes.some(node => node.props.role === 'dialog'), false)
    f4ClickHandover(nodes)
    nodes = harness.render()
    assert.equal(
      nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true').props.value,
      'w1',
      'cancelling must not remember the previous target workspace',
    )

    nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
      .props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    const closePreview = nodes.find(
      node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'cancel',
    )
    assert.ok(closePreview, 'the preview should still expose its cancel action')
    closePreview.props.onClick()
    nodes = harness.render()
    assert.equal(harness.calls.connectArgs.length, 0, 'closing the preview must not connect anywhere')
    f4ClickHandover(nodes)
    nodes = harness.render()
    assert.equal(
      nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true').props.value,
      'w1',
      'a closed preview must not leak its target into the next handover',
    )
  } finally {
    harness.restoreFetch()
  }
})

test('a target workspace removed after confirmation fails visibly instead of writing into another workspace', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  harness.rootProps.useWorkspaces = f4WorkspaceList
  harness.setFetch(async (url) => {
    if (url === '/dsh-handover/presets') {
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [] }) }
    }
    assert.equal(url, '/dsh-handover/generate')
    return { ok: true, status: 200, json: async () => f4GeneratePayload() }
  })
  try {
    let nodes = harness.reset()
    f4ClickHandover(nodes)
    nodes = harness.render()
    nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
      .props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()

    // w2 在预览期间被移除（其它 workspace 还在）
    harness.rootProps.useWorkspaces = () => [
      { workspaceId: 'w1', title: 'A 项目', sessionIds: ['s1'] },
    ]
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    assert.equal(harness.calls.connectArgs.length, 0, 'must not silently fall back to the current workspace')
    assert.equal(harness.calls.drafts.length, 0)
    assert.ok(
      nodes.some(
        node => typeof node.props.title === 'string' && node.props.title.includes(zh.errorNoTargetWorkspace),
      ),
      'the removal must be reported to the user',
    )
  } finally {
    harness.restoreFetch()
  }
})

test('a session missing from every workspace shows a placeholder and still lets the user pick a target', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  harness.rootProps.useWorkspaces = () => [
    { workspaceId: 'w1', title: 'A 项目', sessionIds: [] },
    { workspaceId: 'w2', title: 'B 项目', sessionIds: [] },
  ]
  harness.setFetch(async (url) => {
    if (url === '/dsh-handover/presets') {
      return { ok: true, status: 200, json: async () => ({ ok: true, presets: [] }) }
    }
    assert.equal(url, '/dsh-handover/generate')
    return { ok: true, status: 200, json: async () => f4GeneratePayload() }
  })
  try {
    let nodes = harness.reset()
    f4ClickHandover(nodes)
    nodes = harness.render()
    const select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-workspace'] === 'true')
    assert.equal(select.props.value, '', 'no owning workspace means no implicit target')
    const placeholder = nodes.find(
      node => node.tag === 'option' && node.props['data-dsh-handover-workspace-option'] === 'true'
        && node.props.value === '',
    )
    assert.ok(placeholder, 'a placeholder should explain why nothing is preselected')
    assert.equal(placeholder.props.disabled, true)
    assert.ok(placeholder.children.includes(zh.pickWorkspaceMissing))
    select.props.onChange({ target: { value: 'w2' } })
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.deepEqual(harness.calls.connectArgs, [['w2']])
  } finally {
    harness.restoreFetch()
  }
})

test('preset loading failure is retryable and confirming the default leaves connectWorkspace unchanged', async () => {
  const harness = createPickerHarness()
  const zh = harness.dictionaries.at(-1).zh
  let rosterAttempts = 0
  harness.setFetch(async (url) => {
    if (url === '/dsh-handover/presets') {
      rosterAttempts += 1
      if (rosterAttempts === 1) throw new TypeError('offline')
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, presets: [{ id: 'research', name: '研究' }] }),
      }
    }
    assert.equal(url, '/dsh-handover/generate')
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        prompt: '## 目标\n\n任务',
        model: { provider: 'demo', model: 'demo-model' },
        stats: { turns: 1, elapsedMs: 10 },
        missing: [],
        draft: { mode: 'append' },
      }),
    }
  })
  try {
    let nodes = harness.reset()
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover'] !== undefined).props.onClick()
    nodes = harness.render()
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    let select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.ok(select)
    assert.equal(select.props.disabled, true, 'a failed roster leaves the default-only select disabled')
    assert.deepEqual(
      nodes
        .filter(node => node.tag === 'option' && node.props['data-dsh-handover-preset-option'] === 'true')
        .map(option => option.props.value),
      [''],
    )
    assert.ok(nodes.some(node => node.children.includes(zh.pickPresetsFailed)))
    const retry = nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-preset-retry'] === 'true')
    assert.ok(retry, 'a failed roster should expose a retry button')

    retry.props.onClick()
    nodes = harness.render()
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    select = nodes.find(node => node.tag === 'select' && node.props['data-dsh-handover-preset'] === 'true')
    assert.equal(select.props.disabled, false)
    assert.equal(select.props.value, '')
    assert.deepEqual(
      nodes
        .filter(node => node.tag === 'option' && node.props['data-dsh-handover-preset-option'] === 'true')
        .map(option => option.props.value),
      ['', 'research'],
    )
    assert.equal(rosterAttempts, 2)

    nodes.find(node => node.tag === 'button' && node.children.includes(zh.pickConfirm)).props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    nodes = harness.render()
    const generate = harness.calls.fetch.find(call => call.method === 'POST')
    assert.equal(Object.hasOwn(generate.body, 'agentPreset'), false)
    nodes.find(node => node.tag === 'button' && node.props['data-dsh-handover-action'] === 'write').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))

    assert.deepEqual(harness.calls.connectArgs, [['w1']], 'the default flow must not add a second argument')
    assert.equal(harness.calls.drafts.length, 1)
    assert.deepEqual(harness.calls.order, ['connect', 'retain', 'draft', 'open', 'release'])
  } finally {
    harness.restoreFetch()
  }
})

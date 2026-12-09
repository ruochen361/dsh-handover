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

test('locale dictionaries cover cancellation and open-timeout reasons', () => {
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
  for (const key of ['errorCancelled', 'errorOpenTimeout', 'errorNoWorkspace', 'errorDraftBlocked']) {
    assert.equal(typeof dictionaries.zh[key], 'string', `zh.${key}`)
    assert.equal(typeof dictionaries.en[key], 'string', `en.${key}`)
  }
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

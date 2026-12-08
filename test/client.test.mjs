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
  let injectedHost = null

  const ctx = {
    slots: {
      inject(host, callback) {
        injectedHost = host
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

  assert.equal(injectedHost, 'conversation.chat.turnTail')
  assert.equal(registrations.length, 1)

  const slot = registrations[0]
  assert.equal(slot.name, 'conversation.chat.turnTail')
  assert.equal(slot.id, 'dsh-handover')
  assert.equal(slot.order, 50)
  assert.equal(typeof slot.component, 'function')
  assert.equal(typeof slot.label, 'function')
  assert.equal(slot.label(), '交接')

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

import test from 'node:test'
import assert from 'node:assert/strict'

import { CONFIG_DEFAULTS, Config, resolveConfig } from '../lib/config.mjs'
import * as plugin from '../index.js'

/** Turn the volatile references a validated config carries into plain values. */
function plain(cfg) {
  return Object.fromEntries(Object.entries(cfg).map(([key, value]) => [key, value.get()]))
}

test('Config is a schemastery schema and a standard schema', () => {
  assert.equal(Config.type, 'object')
  assert.equal(typeof Config['~standard'].validate, 'function')
  assert.equal(plugin.Config, Config)
})

test('every field is volatile so the plugin page can show a form', () => {
  // dsh-settings only lists namespaces whose schema has volatile fields
  // (volatileForm returns undefined otherwise), and write() rejects the rest.
  for (const [key, field] of Object.entries(Config.dict)) {
    assert.equal(field.meta.volatile, true, key)
  }
})

test('an entry without config gets every documented default', () => {
  const cfg = Config({})
  assert.equal(typeof cfg.windowTurns.get, 'function')
  assert.deepEqual(plain(cfg), CONFIG_DEFAULTS)
  assert.deepEqual(plain(Config(undefined)), CONFIG_DEFAULTS)
  assert.deepEqual(plain(Config(null)), CONFIG_DEFAULTS)
})

test('valid overrides pass validation unchanged', () => {
  const cfg = Config({
    windowTurns: 4,
    maxDigestChars: 12000,
    maxOutputTokens: 2048,
    timeoutMs: 30000,
    maxBodyBytes: 8192,
    draftMode: 'keep',
    language: 'en',
  })
  assert.deepEqual(plain(cfg), {
    windowTurns: 4,
    maxDigestChars: 12000,
    maxOutputTokens: 2048,
    timeoutMs: 30000,
    maxBodyBytes: 8192,
    draftMode: 'keep',
    language: 'en',
  })
})

test('resolveConfig reads both plain configs and volatile references', () => {
  assert.deepEqual(resolveConfig(Config({ windowTurns: 5, language: 'en' })), {
    ...CONFIG_DEFAULTS,
    windowTurns: 5,
    language: 'en',
  })
  assert.deepEqual(resolveConfig({ windowTurns: 7, draftMode: 'replace' }), {
    ...CONFIG_DEFAULTS,
    windowTurns: 7,
    draftMode: 'replace',
  })
  assert.deepEqual(resolveConfig(undefined), CONFIG_DEFAULTS)
})

test('resolveConfig follows a volatile reference after it is rewritten', () => {
  // Same protocol as cosmokit: a frozen { get } object with a write symbol.
  // The loader keeps the reference and rewrites its value on save.
  const write = Symbol.for('cosmokit.volatile.write')
  let current = 20
  const ref = Object.freeze({ get: () => current, [write]: (next) => { current = next } })
  const cfg = { windowTurns: ref, draftMode: 'keep' }

  assert.equal(resolveConfig(cfg).windowTurns, 20)
  current = 40
  assert.equal(resolveConfig(cfg).windowTurns, 40)
})

test('out-of-range numbers are rejected at activation, not silently defaulted', () => {
  for (const [key, min, max] of [
    ['windowTurns', 1, 100],
    ['maxDigestChars', 1000, 200000],
    ['maxOutputTokens', 256, 200000],
    ['timeoutMs', 1000, 600000],
    ['maxBodyBytes', 1024, 1048576],
  ]) {
    assert.throws(() => Config({ [key]: min - 1 }), new RegExp(`\\$\\.${key}`), key)
    assert.throws(() => Config({ [key]: max + 1 }), new RegExp(`\\$\\.${key}`), key)
    // min + 0.5 stays inside [min, max], so this exercises .step(1), not the range check.
    assert.throws(() => Config({ [key]: min + 0.5 }), new RegExp(`\\$\\.${key}`), `${key} step`)
  }
})

test('unknown enum members are rejected', () => {
  assert.throws(() => Config({ draftMode: 'overwrite' }), /\$\.draftMode/)
  assert.throws(() => Config({ language: 'fr' }), /\$\.language/)
})

test('the form projection sees ranges, defaults, descriptions and enum choices', () => {
  const fields = Config.dict

  assert.equal(fields.windowTurns.meta.default, 12)
  assert.equal(fields.windowTurns.meta.min, 1)
  assert.equal(fields.windowTurns.meta.max, 100)
  assert.equal(fields.windowTurns.meta.step, 1)
  assert.match(fields.windowTurns.meta.description, /回合/)

  assert.equal(fields.maxDigestChars.meta.default, 30000)
  assert.equal(fields.maxOutputTokens.meta.default, 8192)
  assert.equal(fields.timeoutMs.meta.default, 90000)
  assert.equal(fields.maxBodyBytes.meta.default, 65536)

  assert.deepEqual(fields.draftMode.list.map((item) => item.value), ['append', 'replace', 'keep'])
  assert.equal(fields.draftMode.meta.default, 'append')
  assert.match(fields.draftMode.meta.description, /append/)

  assert.deepEqual(fields.language.list.map((item) => item.value), ['auto', 'zh', 'en'])
  assert.equal(fields.language.meta.default, 'auto')
})

test('simplify drops values equal to the defaults', () => {
  assert.deepEqual(Config.simplify({ windowTurns: 20, draftMode: 'keep' }), {
    windowTurns: 20,
    draftMode: 'keep',
  })
})

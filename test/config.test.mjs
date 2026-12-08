import test from 'node:test'
import assert from 'node:assert/strict'

import { CONFIG_DEFAULTS, resolveConfig } from '../lib/config.mjs'

test('defaults are returned for non-object input', () => {
  assert.deepEqual(resolveConfig(undefined), CONFIG_DEFAULTS)
  assert.deepEqual(resolveConfig(null), CONFIG_DEFAULTS)
  assert.deepEqual(resolveConfig('nope'), CONFIG_DEFAULTS)
  assert.deepEqual(resolveConfig([]), CONFIG_DEFAULTS)
})

test('valid values override defaults', () => {
  const cfg = resolveConfig({
    windowTurns: 4,
    maxDigestChars: 12000,
    maxOutputTokens: 2048,
    timeoutMs: 30000,
    maxBodyBytes: 8192,
    draftMode: 'keep',
    language: 'en',
  })
  assert.equal(cfg.windowTurns, 4)
  assert.equal(cfg.maxDigestChars, 12000)
  assert.equal(cfg.maxOutputTokens, 2048)
  assert.equal(cfg.timeoutMs, 30000)
  assert.equal(cfg.maxBodyBytes, 8192)
  assert.equal(cfg.draftMode, 'keep')
  assert.equal(cfg.language, 'en')
})

test('invalid values fall back to their default', () => {
  const cfg = resolveConfig({
    windowTurns: 0,
    maxDigestChars: 10,
    maxOutputTokens: 3.5,
    timeoutMs: 'soon',
    maxBodyBytes: -1,
    draftMode: 'overwrite',
    language: 'fr',
  })
  assert.deepEqual(cfg, CONFIG_DEFAULTS)
})

test('unknown keys are ignored', () => {
  const cfg = resolveConfig({ windowTurns: 3, extra: true })
  assert.equal(cfg.windowTurns, 3)
  assert.equal('extra' in cfg, false)
})

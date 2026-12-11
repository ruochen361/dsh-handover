import test from 'node:test'
import assert from 'node:assert/strict'

import { ROUTE_PATH, validateGenerateBody } from '../index.js'

test('route path is the documented endpoint', () => {
  assert.equal(ROUTE_PATH, '/dsh-handover/generate')
})

test('accepts a minimal valid body', () => {
  assert.deepEqual(validateGenerateBody({ sessionId: 'session-42' }), {
    ok: true,
    sessionId: 'session-42',
    endSeq: undefined,
    windowTurns: undefined,
  })
})

test('accepts and trims an endSeq', () => {
  assert.deepEqual(validateGenerateBody({ sessionId: ' session-42 ', endSeq: 1234 }), {
    ok: true,
    sessionId: 'session-42',
    endSeq: 1234,
    windowTurns: undefined,
  })
})

test('accepts an in-range windowTurns override', () => {
  assert.deepEqual(validateGenerateBody({ sessionId: 's', windowTurns: 1 }), {
    ok: true,
    sessionId: 's',
    endSeq: undefined,
    windowTurns: 1,
  })
  assert.equal(validateGenerateBody({ sessionId: 's', windowTurns: 100 }).windowTurns, 100)
})

test('rejects non-object bodies and bad session ids', () => {
  for (const value of [null, 'x', 3, [], {}]) {
    assert.equal(validateGenerateBody(value).ok, false)
  }
  assert.equal(validateGenerateBody({ sessionId: '' }).code, 'bad-request')
  assert.equal(validateGenerateBody({ sessionId: '   ' }).code, 'bad-request')
  assert.equal(validateGenerateBody({ sessionId: 42 }).code, 'bad-request')
  assert.equal(validateGenerateBody({ sessionId: 'x'.repeat(201) }).code, 'bad-request')
  assert.equal(validateGenerateBody({ sessionId: 'a\u0000b' }).code, 'bad-request')
})

test('rejects malformed endSeq values', () => {
  for (const endSeq of [-1, 1.5, '12', null, Number.NaN]) {
    assert.equal(validateGenerateBody({ sessionId: 's', endSeq }).code, 'bad-request')
  }
})

test('rejects out-of-range or non-integer windowTurns values', () => {
  for (const windowTurns of [0, 101, 1.5, '12', null, Number.NaN]) {
    assert.equal(validateGenerateBody({ sessionId: 's', windowTurns }).code, 'bad-request')
  }
})

test('ignores unknown fields', () => {
  assert.equal(validateGenerateBody({ sessionId: 's', future: true }).ok, true)
})

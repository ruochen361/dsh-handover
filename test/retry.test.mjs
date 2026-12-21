import { test } from 'node:test'
import assert from 'node:assert/strict'
import { failureFacts, retryDelay } from '../lib/retry.mjs'

const NORMAL = {
  mode: 'normal',
  maxRetries: 5,
  retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  jitterRatio: 0.1,
}

test('normal policy delays follow DSH exponential backoff with symmetric jitter and a cap', () => {
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 0, () => 0.5), 500)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 1, () => 0.5), 1000)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 4, () => 0.5), 8000)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 0, () => 0), 450)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 0, () => 1), 550)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 4, () => 0), 7200)
  const capped = { ...NORMAL, initialDelayMs: 8000, jitterRatio: 0 }
  assert.equal(retryDelay(capped, { code: 'RATE_LIMIT' }, 0, () => 0), 8000)
  assert.equal(retryDelay(capped, { code: 'RATE_LIMIT' }, 2, () => 0), 10_000)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 4, () => 1), 8800)
})

test('normal policy retries only listed codes and stops at maxRetries', () => {
  assert.equal(retryDelay(NORMAL, { code: 'AUTH' }, 0, () => 0.5), null)
  assert.equal(retryDelay(NORMAL, { code: 'UNKNOWN' }, 0, () => 0.5), null)
  assert.equal(retryDelay(NORMAL, {}, 0, () => 0.5), null)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 5, () => 0.5), null)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT' }, 4, () => 0.5), 8000)
  assert.equal(retryDelay({ ...NORMAL, maxRetries: 0 }, { code: 'RATE_LIMIT' }, 0, () => 0.5), null)
  assert.equal(retryDelay({ ...NORMAL, maxRetries: 1 }, { code: 'RATE_LIMIT' }, 0, () => 0.5), 500)
})

test('always policy retries any code and keeps the delay cap', () => {
  const always = { mode: 'always', initialDelayMs: 5, maxDelayMs: 50, jitterRatio: 0 }
  assert.equal(retryDelay(always, { code: 'AUTH' }, 0, () => 0.5), 5)
  assert.equal(retryDelay(always, { code: 'AUTH' }, 1, () => 0.5), 10)
  assert.equal(retryDelay(always, { code: 'AUTH' }, 100, () => 0.5), 50)
  assert.equal(retryDelay(always, {}, 100, () => 0.5), 50)
  assert.equal(retryDelay({ ...always, mode: 'normal', maxRetries: 1 }, { code: 'AUTH' }, 0, () => 0.5), null)
})

test('a provider retry-after hint wins inside the delay cap and is refused above it', () => {
  const hinted = { code: 'RATE_LIMIT', providerRetryAfterMs: 1200 }
  assert.equal(retryDelay(NORMAL, hinted, 0, () => 0), 1200)
  assert.equal(retryDelay(NORMAL, hinted, 4, () => 0), 1200)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT', providerRetryAfterMs: 10_000 }, 0, () => 0), 10_000)
  assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT', providerRetryAfterMs: 10_001 }, 0, () => 0), null)
  assert.equal(retryDelay(NORMAL, { code: 'AUTH', providerRetryAfterMs: 100 }, 0, () => 0), null)
  const always = { mode: 'always', initialDelayMs: 5, maxDelayMs: 50, jitterRatio: 0 }
  assert.equal(retryDelay(always, { code: 'RATE_LIMIT', providerRetryAfterMs: 200 }, 0, () => 0), 5)
  assert.equal(retryDelay(always, { code: 'RATE_LIMIT', providerRetryAfterMs: 50 }, 0, () => 0), 50)
  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(retryDelay(NORMAL, { code: 'RATE_LIMIT', providerRetryAfterMs: bad }, 0, () => 0.5), 500)
  }
})

test('malformed or missing policies never schedule a retry', () => {
  const failure = { code: 'RATE_LIMIT' }
  assert.equal(retryDelay(null, failure, 0), null)
  assert.equal(retryDelay(undefined, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, mode: 'sometimes' }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, initialDelayMs: 0 }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, initialDelayMs: 20_000 }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, maxDelayMs: Number.POSITIVE_INFINITY }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, jitterRatio: 1.5 }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, retryableCodes: 'RATE_LIMIT' }, failure, 0), null)
  assert.equal(retryDelay({ ...NORMAL, maxRetries: -1 }, failure, 0), null)
  assert.equal(retryDelay(NORMAL, failure, -1), null)
  assert.equal(retryDelay(NORMAL, failure, 0.5), null)
  assert.equal(retryDelay(NORMAL, failure, 0, () => 0), 450)
})

test('failure facts come from a LlmFailure-shaped finish or a coded error', () => {
  assert.deepEqual(
    failureFacts({ code: 'RATE_LIMIT', message: '429', providerRetryAfterMs: 1500 }),
    { code: 'RATE_LIMIT', message: '429', providerRetryAfterMs: 1500 },
  )
  const coded = Object.assign(new Error('socket closed'), { code: 'TRANSPORT' })
  assert.deepEqual(failureFacts(coded), { code: 'TRANSPORT', message: 'socket closed' })
  const wrapped = Object.assign(new Error('outer text'), {
    code: 'SERVER',
    failure: { code: 'SERVER', message: 'upstream 503', providerRetryAfterMs: 200 },
  })
  assert.deepEqual(failureFacts(wrapped), { code: 'SERVER', message: 'upstream 503', providerRetryAfterMs: 200 })
})

test('unknown failures and mismatched failure snapshots do not become retryable', () => {
  assert.deepEqual(failureFacts(new Error('socket closed')), { code: 'UNKNOWN', message: 'socket closed' })
  assert.deepEqual(failureFacts('boom'), { code: 'UNKNOWN', message: 'boom' })
  assert.deepEqual(failureFacts(null), { code: 'UNKNOWN', message: 'the model request failed' })
  assert.deepEqual(failureFacts({ message: 'no code' }), { code: 'UNKNOWN', message: 'no code' })
  const mismatched = Object.assign(new Error('outer text'), {
    code: 'UNKNOWN',
    failure: { code: 'RATE_LIMIT', message: '429' },
  })
  assert.deepEqual(failureFacts(mismatched), { code: 'UNKNOWN', message: 'outer text' })
})

test('invalid retry-after hints are dropped', () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1000', null]) {
    const facts = failureFacts({ code: 'RATE_LIMIT', message: '429', providerRetryAfterMs: bad })
    assert.equal('providerRetryAfterMs' in facts, false)
  }
})

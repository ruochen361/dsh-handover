/**
 * Provider-policy retry decisions for handover generation.
 *
 * Mirrors the parts of DSH's in-session `dsh-llm-retry` executor that apply to a
 * single, tool-less LLM request: provider-owned normal/always modes, the
 * configured retryable failure codes, provider retry-after hints, and bounded
 * exponential backoff with symmetric jitter. The caller owns waiting, retry
 * counting, cancellation and the process-wide timeout.
 */

function readMessage(value) {
  if (value !== null && typeof value === 'object' && typeof value.message === 'string' && value.message.length > 0) {
    return value.message
  }
  return 'the model request failed'
}

function readFailure(value) {
  if (value === null || typeof value !== 'object') return null
  const code = typeof value.code === 'string' && value.code.length > 0 ? value.code : ''
  if (code === '') return null
  const facts = { code, message: readMessage(value) }
  const after = value.providerRetryAfterMs
  if (typeof after === 'number' && Number.isFinite(after) && after > 0) facts.providerRetryAfterMs = after
  return facts
}

/**
 * Detach the retry-relevant facts from a thrown error or a `finish.failure`.
 * Like DSH's `normalizeLlmFailure`, a carried `failure` snapshot is trusted
 * only when its code agrees with the error's own code. Other unknowns become
 * `UNKNOWN`, which no normal policy retries.
 * @param {unknown} value
 * @returns {{code: string, message: string, providerRetryAfterMs?: number}}
 */
export function failureFacts(value) {
  if (typeof value === 'string') {
    return { code: 'UNKNOWN', message: value.length > 0 ? value : 'the model request failed' }
  }
  if (value === null || typeof value !== 'object') {
    return { code: 'UNKNOWN', message: 'the model request failed' }
  }
  const ownCode = typeof value.code === 'string' && value.code.length > 0 ? value.code : ''
  const carried = readFailure(value.failure)
  if (carried !== null && carried.code === ownCode) return carried
  const direct = readFailure(value)
  if (direct !== null) return direct
  return { code: 'UNKNOWN', message: readMessage(value) }
}

function localDelay(policy, retry, random) {
  const exponent = Math.min(retry - 1, 1024)
  const exponential = Math.min(policy.initialDelayMs * 2 ** exponent, policy.maxDelayMs)
  // jitterRatio ∈ [0, 1] makes the multiplier span [1 - ratio, 1 + ratio].
  const multiplier = 1 - policy.jitterRatio + 2 * policy.jitterRatio * random()
  return Math.min(exponential * multiplier, policy.maxDelayMs)
}

/**
 * Decide whether another attempt is allowed and how long to wait first.
 *
 * @param {object | null | undefined} policy DSH's resolved provider retry policy.
 * @param {{code?: string, providerRetryAfterMs?: number} | null | undefined} failure
 * @param {number} retriesSoFar Retries already performed for this request (not attempts).
 * @param {() => number} [random] Injectable randomness for deterministic tests.
 * @returns {number | null} Delay in milliseconds, or null when no retry should happen.
 */
export function retryDelay(policy, failure, retriesSoFar, random = Math.random) {
  if (policy === null || typeof policy !== 'object') return null
  const normal = policy.mode === 'normal'
  if (!normal && policy.mode !== 'always') return null
  const { initialDelayMs, maxDelayMs, jitterRatio } = policy
  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0) return null
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0) return null
  if (initialDelayMs > maxDelayMs) return null
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) return null
  if (!Number.isSafeInteger(retriesSoFar) || retriesSoFar < 0) return null

  if (normal) {
    if (!Number.isSafeInteger(policy.maxRetries) || policy.maxRetries < 0) return null
    if (!Array.isArray(policy.retryableCodes) || !policy.retryableCodes.includes(failure?.code)) return null
    if (retriesSoFar >= policy.maxRetries) return null
  }

  const retry = retriesSoFar + 1
  const after = failure?.providerRetryAfterMs
  if (typeof after === 'number' && Number.isFinite(after) && after > 0) {
    if (after > maxDelayMs) {
      // DSH refuses an over-long provider hint in normal mode, but always mode
      // ignores hints it cannot honor instead of giving up its retry.
      return normal ? null : localDelay(policy, retry, random)
    }
    return after
  }
  return localDelay(policy, retry, random)
}

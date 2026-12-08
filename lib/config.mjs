/**
 * Configuration for the handover plugin.
 *
 * v1 deliberately exports no Cordis `Config` schema: this directory is a
 * linked ("link:") install, so a runtime dependency on `@deepseek-ai/schemastery`
 * may not resolve. The bundle row's `config` object is merged over the defaults
 * below; every invalid value silently falls back to its default so a typo can
 * never take the route down.
 */

export const CONFIG_DEFAULTS = Object.freeze({
  /** Number of complete turns folded into the digest, counting back from the cut. */
  windowTurns: 12,
  /** Hard budget for the digest text, in characters. */
  maxDigestChars: 30000,
  /** Output token cap for the generated brief (reasoning tokens included). */
  maxOutputTokens: 8192,
  /** Wall-clock limit for one generation. */
  timeoutMs: 90000,
  /** Request body cap, in bytes. */
  maxBodyBytes: 65536,
  /** What to do when the target blank session already holds a draft. */
  draftMode: 'append',
  /** Brief language; `auto` follows the conversation's language. */
  language: 'auto',
})

const LIMITS = {
  windowTurns: [1, 100],
  maxDigestChars: [1000, 200000],
  maxOutputTokens: [256, 200000],
  timeoutMs: [1000, 600000],
  maxBodyBytes: [1024, 1048576],
}

const DRAFT_MODES = new Set(['append', 'replace', 'keep'])
const LANGUAGES = new Set(['auto', 'zh', 'en'])

/**
 * Merge a raw bundle config over the defaults.
 * @param {unknown} raw - the bundle row's `config` value (any JSON).
 * @returns {typeof CONFIG_DEFAULTS} a complete, validated configuration.
 */
export function resolveConfig(raw) {
  const cfg = { ...CONFIG_DEFAULTS }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return cfg

  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = raw[key]
    if (!Number.isInteger(value) || value < min || value > max) continue
    cfg[key] = value
  }

  if (typeof raw.draftMode === 'string' && DRAFT_MODES.has(raw.draftMode)) cfg.draftMode = raw.draftMode
  if (typeof raw.language === 'string' && LANGUAGES.has(raw.language)) cfg.language = raw.language
  return cfg
}

/**
 * Configuration for the handover plugin.
 *
 * Exports a Cordis `Config` schema so the bundle row gets a real form in the
 * plugin page: defaults, ranges and enum choices come from the schema instead
 * of being re-typed into the page. Every field is `.volatile()` because the
 * settings form only lists volatile fields — and a volatile field is written
 * into the running plugin's config reference instead of restarting it, so the
 * next request reads the new value through `resolveConfig`.
 */

import Schema from '@deepseek-ai/schemastery'

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/**
 * Unwrap one schemastery volatile reference, leaving plain config values alone.
 * @param {unknown} value - a plain value or a `{ get(): T }` config reference.
 * @returns {unknown} the current plain value.
 */
function readValue(value) {
  if (typeof value !== 'object' || value === null || !(VOLATILE_WRITE in value)) return value
  return value.get()
}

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

export const LIMITS = {
  windowTurns: [1, 100],
  maxDigestChars: [1000, 200000],
  maxOutputTokens: [256, 200000],
  timeoutMs: [1000, 600000],
  maxBodyBytes: [1024, 1048576],
}

const DRAFT_MODES = new Set(['append', 'replace', 'keep'])
const LANGUAGES = new Set(['auto', 'zh', 'en'])

/** Build one bounded integer field from the limits and defaults above. */
function numberField(key, description) {
  const [min, max] = LIMITS[key]
  return Schema.number()
    .min(min)
    .max(max)
    .step(1)
    .default(CONFIG_DEFAULTS[key])
    .description(description)
    .volatile()
}

/**
 * Cordis plugin config schema.
 *
 * Every field has a default, so an entry without `config` starts with the
 * documented defaults; out-of-range values and unknown enum members are
 * rejected at activation instead of being silently replaced. Fields are
 * volatile so the plugin page renders a form and saves without a restart.
 */
export const Config = Schema.object({
  windowTurns: numberField('windowTurns', '向前折叠的完整回合数（1–100）。'),
  maxDigestChars: numberField('maxDigestChars', '素材文本的字符预算（1000–200000）。'),
  maxOutputTokens: numberField('maxOutputTokens', '任务书输出上限，含推理 token（256–200000）；触顶按截断失败处理。'),
  timeoutMs: numberField('timeoutMs', '单次生成的墙钟上限（1000–600000 ms）。'),
  maxBodyBytes: numberField('maxBodyBytes', '生成请求的 body 上限（1024–1048576 字节）。'),
  draftMode: Schema.union(['append', 'replace', 'keep'])
    .default(CONFIG_DEFAULTS.draftMode)
    .description('目标会话已有草稿时：append 追加、replace 替换、keep 保留并停在原会话。')
    .volatile(),
  language: Schema.union(['auto', 'zh', 'en'])
    .default(CONFIG_DEFAULTS.language)
    .description('任务书语言：auto 跟随对话，或强制 zh / en。')
    .volatile(),
})

/**
 * Merge a raw bundle config (plain values or volatile references) over the defaults.
 * @param {unknown} raw - the bundle row's `config` value (any JSON), or the
 *   resolved Cordis config whose fields are `{ get(): T }` references.
 * @returns {typeof CONFIG_DEFAULTS} a complete, validated configuration snapshot.
 */
export function resolveConfig(raw) {
  const cfg = { ...CONFIG_DEFAULTS }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return cfg

  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = readValue(raw[key])
    if (!Number.isInteger(value) || value < min || value > max) continue
    cfg[key] = value
  }

  const draftMode = readValue(raw.draftMode)
  if (typeof draftMode === 'string' && DRAFT_MODES.has(draftMode)) cfg.draftMode = draftMode
  const language = readValue(raw.language)
  if (typeof language === 'string' && LANGUAGES.has(language)) cfg.language = language
  return cfg
}

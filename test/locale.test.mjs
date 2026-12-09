/**
 * Packaging-locale guard.
 *
 * DSH reads `locale/<lang>.json` to render a bundle's title and description in
 * Plugin Manager *without activating the plugin*, so a missing file, a missing
 * export, or an empty `meta.title` degrades the plugin page silently.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const read = (lang) => JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))

test('manifest exports and ships the locale files', () => {
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(pkg.files.includes('locale/*.json'), 'files must include locale/*.json')
})

test('every locale declares a non-empty meta title and description', () => {
  for (const lang of ['en', 'zh']) {
    const { meta } = read(lang)
    assert.equal(typeof meta?.title, 'string', `${lang}.meta.title`)
    assert.ok(meta.title.trim().length > 0, `${lang}.meta.title is empty`)
    assert.equal(typeof meta?.description, 'string', `${lang}.meta.description`)
    assert.ok(meta.description.trim().length > 0, `${lang}.meta.description is empty`)
  }
})

test('localized titles are actually translated', () => {
  assert.notEqual(read('en').meta.title, read('zh').meta.title)
})

test('a declared detail document exists', () => {
  for (const lang of ['en', 'zh']) {
    const detail = read(lang).meta?.detail
    if (typeof detail !== 'string') continue
    assert.doesNotThrow(
      () => readFileSync(new URL(`../${detail}`, import.meta.url), 'utf8'),
      `${lang}.meta.detail points at a missing file`,
    )
  }
})

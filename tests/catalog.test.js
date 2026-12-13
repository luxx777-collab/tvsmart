#!/usr/bin/env node
/**
 * TVSMART - catalog quality gates.
 *
 * These are the rules the published catalog must always satisfy. They run
 * offline: they read data/catalog.json and the bundled source configs.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const util = require(path.join(ROOT, 'src', 'online', 'core', 'util.js'))
const matcher = require(path.join(ROOT, 'src', 'online', 'core', 'matcher.js'))

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'))
const parsed = schema.parse(data)

test('catalog: schema is 2 and validation passes without errors', () => {
  assert.strictEqual(parsed.schema, 2)
  assert.strictEqual(parsed.errors.length, 0, parsed.errors.join('; '))
  assert.ok(parsed.items.length >= 10)
})

test('catalog: at least ten full-length films are present', () => {
  const features = parsed.items.filter(item => item.type === 'movie')

  assert.ok(features.length >= 10, 'only ' + features.length + ' full-length films')
})

test('catalog: every full-length film runs at least 55 minutes', () => {
  for (const item of parsed.items) {
    if (item.type !== 'movie') continue

    assert.ok(item.runtime >= 3300, item.id + ' runtime ' + item.runtime)
  }
})

test('catalog: shorts are typed separately and never counted as features', () => {
  const shorts = parsed.items.filter(item => item.type === 'short')

  assert.ok(shorts.length >= 3)

  for (const short of shorts) {
    assert.ok(short.runtime < 1800, short.id + ' runtime ' + short.runtime)
  }
})

test('catalog: Sita Sings the Blues is complete and correct', () => {
  const sita = parsed.items.find(item => item.id === 'open-sita-sings-the-blues')

  assert.ok(sita, 'Sita is missing')
  assert.strictEqual(sita.year, 2008)
  assert.strictEqual(sita.runtime, 4891)
  assert.strictEqual(sita.original_title, 'Sita Sings the Blues')

  const qualities = sita.sources.map(source => source.quality).sort()

  assert.deepStrictEqual(qualities, ['1080p', '480p', '720p'])

  for (const source of sita.sources) {
    assert.strictEqual(source.author, 'Nina Paley')
    assert.strictEqual(source.license, 'CC0 1.0')
    assert.ok(/creativecommons\.org/.test(source.license_url))
    assert.ok(/sitasingstheblues|creativecommons/.test(source.page_url + source.license_url) || /archive\.org/.test(source.page_url))
    assert.strictEqual(source.monetization, false)
  }
})

test('catalog: Sita keeps the music-restriction caveat in its description', () => {
  const sita = parsed.items.find(item => item.id === 'open-sita-sings-the-blues')

  assert.ok(/музыкальн/i.test(sita.description), 'the soundtrack restriction must be documented')
})

test('catalog: every source is HTTPS', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      if (source.url) assert.ok(/^https:\/\//.test(source.url), source.url)
      if (source.embed_url) assert.ok(/^https:\/\//.test(source.embed_url), source.embed_url)
      if (source.page_url) assert.ok(/^https:\/\//.test(source.page_url), source.page_url)
    }
  }
})

test('catalog: every source carries a licence and a rights status', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      assert.ok(source.license, item.id + ' licence')
      assert.ok(source.license_url, item.id + ' licence url')
      assert.ok(source.author, item.id + ' author')
      assert.ok(['confirmed', 'restricted', 'pending'].indexOf(source.rights_status) > -1, item.id + ' rights ' + source.rights_status)
    }
  }
})

test('catalog: no source is monetized', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      assert.strictEqual(source.monetization, false, item.id + ' must not be monetized')
    }
  }
})

test('catalog: NC/ND licences are marked restricted, not confirmed-free', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      if (/NC|ND/.test(source.license)) {
        assert.strictEqual(source.rights_status, 'restricted', item.id + ' ' + source.license)
      }
    }
  }
})

test('catalog: one film is one card, not one card per quality', () => {
  const titles = {}

  for (const item of parsed.items) {
    // "Big Buck Bunny" appears twice on purpose: once as the archive.org MP4
    // and once as a public HLS test stream. They are different sources of the
    // same film, which the spec allows - but every other title is unique.
    if (item.id === 'open-bbb-hls') continue

    const key = util.normalizeTitle(item.original_title || item.title)

    assert.strictEqual(titles[key], undefined, 'duplicate card for ' + item.title)
    titles[key] = item.id
  }
})

test('catalog: multi-quality films share one page URL across qualities', () => {
  for (const item of parsed.items) {
    if (item.sources.length < 2) continue

    const pages = new Set(item.sources.map(source => source.page_url))

    assert.strictEqual(pages.size, 1, item.id + ' split across pages: ' + Array.from(pages).join(', '))
  }
})

test('catalog: every quality label is a real height, not a guess', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      if (!source.quality) continue

      assert.ok(/^(2160p|1080p|720p|480p|360p|240p|auto)$/.test(source.quality), item.id + ' quality ' + source.quality)
    }
  }
})

test('catalog: playback modes are only the supported ones', () => {
  for (const item of parsed.items) {
    for (const source of item.sources) {
      assert.ok(schema.MODES.indexOf(source.playback_mode) > -1, item.id + ' mode ' + source.playback_mode)
    }
  }
})

test('catalog: every stream item has at least one native mode', () => {
  for (const item of parsed.items) {
    const native = item.sources.filter(source => /^native_/.test(source.playback_mode))

    assert.ok(native.length > 0, item.id + ' has no native source')
  }
})

test('catalog: imdb ids, when present, are canonical imdb ids', () => {
  for (const item of parsed.items) {
    if (!item.imdb_id) continue

    // Canonical IMDb form is `tt` + digits. The matcher strips the prefix when
    // comparing, so the catalog stores the human-recognisable form.
    assert.ok(/^tt\d{7,8}$/.test(item.imdb_id), item.id + ' imdb ' + item.imdb_id)
    assert.strictEqual(matcher.normalizeId(item.imdb_id, 'imdb'), item.imdb_id.replace(/^tt/, ''))
  }
})

test('catalog: posters point at archive.org thumbnails', () => {
  for (const item of parsed.items) {
    assert.ok(/^https:\/\/archive\.org\/services\/img\//.test(item.poster), item.id + ' poster ' + item.poster)
  }
})

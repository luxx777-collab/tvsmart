#!/usr/bin/env node
/**
 * TVSMART Online - core module tests: caches, catalog schema, stream ids,
 * VK URL parsing and the playback router.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const cache = require('../src/online/core/cache')
const schema = require('../src/online/core/catalog-schema')
const streamId = require('../src/online/core/stream-id')
const vkUrl = require('../src/online/core/vk-url')
const router = require('../src/online/playback/router')
const lampaInput = require('../src/online/core/lampa-input')
const common = require('../src/online/providers/common')
const util = require('../src/online/core/util')

/* ------------------------------------------------------------------ */
/* Three separate caches (Ошибка 3)                                   */
/* ------------------------------------------------------------------ */

test('cache: metadata, search and streams are independent buckets', () => {
  cache.clear()

  cache.set('metadata', 'm1', { title: 'A' })
  cache.set('search', 's1', { items: ['A'] })
  cache.set('streams', 'st1', { url: 'https://x/a.mp4' })

  assert.strictEqual(cache.get('metadata', 'm1').value.title, 'A')
  assert.deepStrictEqual(cache.get('search', 's1').value.items, ['A'])
  assert.strictEqual(cache.get('streams', 'st1').value.url, 'https://x/a.mp4')

  const stats = cache.stats()

  assert.strictEqual(stats.metadata, 1)
  assert.strictEqual(stats.search, 1)
  assert.strictEqual(stats.streams, 1)
})

test('cache: invalidating search does not touch metadata or streams', () => {
  cache.clear()

  cache.set('metadata', 'm1', { title: 'A' })
  cache.set('search', 's1', { items: ['A'] })
  cache.set('streams', 'st1', { url: 'https://x/a.mp4' })

  cache.invalidate('search')

  assert.ok(cache.get('metadata', 'm1'))
  assert.strictEqual(cache.get('search', 's1'), null)
  assert.ok(cache.get('streams', 'st1'))
})

test('cache: expired temporary stream links are never returned', () => {
  cache.clear()

  cache.set('streams', 'temp', { url: 'https://x/signed.mp4' }, { expiresAt: Date.now() - 1000 })

  assert.strictEqual(cache.get('streams', 'temp'), null)
})

test('cache: a future expiresAt is honoured', () => {
  cache.clear()

  cache.set('streams', 'temp', { url: 'https://x/signed.mp4' }, { expiresAt: Date.now() + 60000 })

  assert.ok(cache.get('streams', 'temp'))
})

test('cache: values are copied so callers cannot mutate the cache', () => {
  cache.clear()

  const value = { list: [1, 2, 3] }

  cache.set('search', 's', value)

  const first = cache.get('search', 's').value

  first.list.push(4)

  assert.deepStrictEqual(cache.get('search', 's').value.list, [1, 2, 3])
})

test('cache: ttl expiry works', async () => {
  cache.clear()

  cache.set('search', 'short', { a: 1 }, { ttl: 500 })

  assert.ok(cache.get('search', 'short'))

  await new Promise(resolve => setTimeout(resolve, 650))

  assert.strictEqual(cache.get('search', 'short'), null)
})

test('cache: generation bump invalidates every prior reader', () => {
  cache.clear()

  cache.set('search', 'k', { v: 1 })

  cache.invalidate('search')
  cache.set('search', 'k', { v: 2 })

  assert.strictEqual(cache.get('search', 'k').value.v, 2)
})

test('cache: the five documented buckets exist with their own limits', () => {
  cache.clear()

  for (const kind of ['metadata', 'sources', 'search', 'streams', 'health']) {
    cache.set(kind, 'k', { kind })
    assert.ok(cache.get(kind, 'k'), kind + ' must be storable')
  }

  assert.strictEqual(cache.stats().total, 5)

  // Unknown bucket names fall back to search instead of creating new stores.
  cache.set('not-a-bucket', 'x', { a: 1 })
  assert.ok(cache.get('search', 'x'))
})

test('cache: defaults match the documented lifetimes', () => {
  assert.strictEqual(cache.DEFAULTS.metadata, 7 * 24 * 60 * 60 * 1000)
  assert.strictEqual(cache.DEFAULTS.sources, 6 * 60 * 60 * 1000)
  assert.strictEqual(cache.DEFAULTS.search, 30 * 60 * 1000)
  assert.strictEqual(cache.DEFAULTS.health, 2 * 60 * 1000)
})

test('cache: clear() empties every bucket and bumps all generations', () => {
  cache.clear()

  cache.set('metadata', 'a', { a: 1 })
  cache.set('streams', 'b', { b: 2 })

  const before = cache.stats()

  cache.clear()

  assert.strictEqual(cache.stats().total, 0)
  assert.ok(cache.stats().generations.metadata > before.generations.metadata)
})

/* ------------------------------------------------------------------ */
/* Redaction of temporary links (Ошибка 5.7)                          */
/* ------------------------------------------------------------------ */

test('util.safeUrl: query and fragment are removed', () => {
  assert.strictEqual(util.safeUrl('https://cdn.tv/film.mp4?token=abc&expires=1#t=10'), 'https://cdn.tv/film.mp4')
})

test('util.redact: URLs lose their query string', () => {
  const text = util.redact('не удалось: https://cdn.tv/f.mp4?token=SECRET&expires=99')

  assert.strictEqual(/SECRET/.test(text), false)
  assert.strictEqual(/expires/.test(text), false)
  assert.ok(/https:\/\/cdn\.tv\/f\.mp4/.test(text))
})

test('util.redact: bare secret parameters are masked', () => {
  const text = util.redact('request failed: access_token=abc123&sig=zzz')

  assert.strictEqual(/abc123/.test(text), false)
  assert.strictEqual(/zzz/.test(text), false)
  assert.ok(/access_token=\*\*\*/.test(text))
})

test('util.redact: ordinary text is untouched', () => {
  assert.strictEqual(util.redact('каталог: 29 фильмов'), 'каталог: 29 фильмов')
})

/* ------------------------------------------------------------------ */
/* Catalog schema v2 and v1 migration                                  */
/* ------------------------------------------------------------------ */

const V2 = {
  schema: 2,
  items: [{
    id: 'movie-001',
    title: 'Название',
    original_title: 'Original title',
    year: 2025,
    type: 'movie',
    runtime: 5400,
    sources: [{
      id: 'source-001',
      provider: 'vk',
      external_id: 'x',
      playback_mode: 'embed',
      page_url: 'https://vk.com/video-1_2',
      embed_url: 'https://vk.com/video_ext.php?oid=1&id=2',
      quality: null,
      language: 'ru',
      verified: false,
      monetization: false
    }]
  }]
}

test('schema: a valid v2 document parses', () => {
  const result = schema.parse(V2)

  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.schema, 2)
  assert.strictEqual(result.items.length, 1)
  assert.strictEqual(result.items[0].sources[0].provider, 'vk')
  assert.strictEqual(result.items[0].sources[0].playback_mode, 'vk_embed')
})

test('schema: an invalid item does not break the whole catalog', () => {
  const result = schema.parse({
    schema: 2,
    items: [
      V2.items[0],
      { id: 'broken', title: '' },
      { id: 'no-sources', title: 'Empty' }
    ]
  })

  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.items.length, 1)
  assert.strictEqual(result.errors.length, 2)
})

test('schema: a v1 catalog is migrated to v2', () => {
  const v1 = {
    schema: 1,
    items: [{
      id: 'open-sintel',
      title: 'Sintel',
      year: 2010,
      license: 'CC BY 3.0',
      license_url: 'https://creativecommons.org/licenses/by/3.0/',
      source_url: 'https://archive.org/details/Sintel',
      author: 'Blender Foundation',
      streams: [{ id: 's1', url: 'https://archive.org/download/Sintel/x.mp4', type: 'mp4', quality: '240p' }]
    }]
  }

  const result = schema.parse(v1)

  assert.strictEqual(result.ok, true)
  assert.strictEqual(result.migrated, true)
  assert.strictEqual(result.items[0].sources.length, 1)
  assert.strictEqual(result.items[0].sources[0].playback_mode, 'native_mp4')
  assert.strictEqual(result.items[0].sources[0].license, 'CC BY 3.0')
})

test('schema: v1 HLS stream is migrated as native_hls', () => {
  const v1 = {
    schema: 1,
    items: [{
      id: 'bbb',
      title: 'Big Buck Bunny',
      hls: true,
      streams: [{ url: 'https://test-streams.mux.dev/x/x.m3u8', type: 'hls', quality: 'auto' }]
    }]
  }

  const result = schema.parse(v1)

  assert.strictEqual(result.items[0].sources[0].playback_mode, 'native_hls')
})

test('schema: non-HTTPS sources are rejected', () => {
  const result = schema.parse({
    schema: 2,
    items: [{
      id: 'x',
      title: 'X',
      sources: [{ url: 'http://example.com/a.mp4' }]
    }]
  })

  assert.strictEqual(result.ok, false)
  assert.strictEqual(result.items.length, 0)
})

test('schema: duplicate ids are skipped with a warning', () => {
  const result = schema.parse({
    schema: 2,
    items: [V2.items[0], V2.items[0]]
  })

  assert.strictEqual(result.items.length, 1)
  assert.ok(result.warnings.length >= 1)
})

test('schema: serialize round-trips', () => {
  const result = schema.parse(V2)
  const out = schema.serialize(result.items)

  assert.strictEqual(out.schema, 2)
  assert.strictEqual(out.items.length, 1)
  assert.strictEqual(out.items[0].id, 'movie-001')
})

test('schema: stats counts sources by provider and mode', () => {
  const result = schema.parse(V2)
  const stats = schema.stats(result.items)

  assert.strictEqual(stats.items, 1)
  assert.strictEqual(stats.sources, 1)
  assert.strictEqual(stats.byProvider.vk, 1)
  assert.strictEqual(stats.byMode.vk_embed, 1)
})

test('schema: the real catalog.json is valid schema 2', () => {
  const data = require('../data/catalog.json')
  const result = schema.parse(data)

  assert.strictEqual(result.schema, 2)
  assert.ok(result.items.length >= 10, 'only ' + result.items.length + ' items')
  assert.strictEqual(result.errors.length, 0, result.errors.join('; '))
})

test('schema: every catalog source is HTTPS and has a mode', () => {
  const data = require('../data/catalog.json')
  const result = schema.parse(data)

  for (const item of result.items) {
    for (const source of item.sources) {
      if (source.url) assert.ok(/^https:\/\//.test(source.url), source.url)
      if (source.embed_url) assert.ok(/^https:\/\//.test(source.embed_url), source.embed_url)
      assert.ok(schema.MODES.indexOf(source.playback_mode) > -1, source.playback_mode)
    }
  }
})

/* ------------------------------------------------------------------ */
/* Stream ids (Ошибка 5)                                              */
/* ------------------------------------------------------------------ */

test('stream-id: id includes provider, movie, quality and audio', () => {
  const id = streamId.id({
    provider: 'open',
    movieId: 'movie-1',
    streamId: 'hls-720p',
    quality: '720p',
    audioTrack: 'Оригинал',
    url: 'https://x/y.m3u8'
  })

  assert.ok(id.indexOf('open:') === 0, id)
  assert.ok(id.indexOf('movie-1') > -1, id)
  assert.ok(id.indexOf('720p') > -1, id)
  assert.ok(id.indexOf('оригинал') > -1, id)
})

test('stream-id: two different films never share an id', () => {
  const a = streamId.hlsId({ provider: 'open', movieId: 'film-a', height: 720, quality: '720p', audioTrack: 'Оригинал', url: 'https://x/1.m3u8' })
  const b = streamId.hlsId({ provider: 'open', movieId: 'film-b', height: 720, quality: '720p', audioTrack: 'Оригинал', url: 'https://x/2.m3u8' })

  assert.notStrictEqual(a, b)
})

test('stream-id: HLS id does not mention Mux', () => {
  const id = streamId.hlsId({
    provider: 'open',
    movieId: 'bbb',
    height: 1080,
    quality: '1080p',
    audioTrack: 'Оригинал',
    url: 'https://test-streams.mux.dev/x/y.m3u8'
  })

  assert.strictEqual(/mux/i.test(id), false)
  assert.strictEqual(/open-bbb-hls/.test(id), false)
})

test('stream-id: the same coordinates produce the same id', () => {
  const parts = { provider: 'open', movieId: 'm', streamId: 's', quality: '720p', audioTrack: 'Ru', url: 'https://x/a.m3u8' }

  assert.strictEqual(streamId.id(parts), streamId.id(parts))
})

test('stream-id: dedupe key ignores formatting differences of the id', () => {
  const a = { provider: 'open', url: 'https://x/a.mp4', voice: 'Оригинал', type: 'mp4', id: 'aaa' }
  const b = { provider: 'open', url: 'https://x/a.mp4', voice: 'Оригинал', type: 'mp4', id: 'bbb' }

  assert.strictEqual(streamId.dedupeKey(a), streamId.dedupeKey(b))
})

test('stream-id: two VK videos with no URL are not collapsed (Ошибка 5.5)', () => {
  const first = { provider: 'vk', voice: 'Оригинал', type: 'embed', externalVideoId: '1_2' }
  const second = { provider: 'vk', voice: 'Оригинал', type: 'embed', externalVideoId: '1_3' }

  assert.notStrictEqual(streamId.dedupeKey(first), streamId.dedupeKey(second))
})

test('stream-id: two RUTUBE records with no URL are not collapsed', () => {
  const first = { provider: 'rutube', voice: 'Оригинал', externalVideoId: 'a' }
  const second = { provider: 'rutube', voice: 'Оригинал', externalVideoId: 'b' }

  assert.notStrictEqual(streamId.dedupeKey(first), streamId.dedupeKey(second))
})

test('stream-id: the same video with the same voice still collapses', () => {
  const first = { provider: 'rutube', voice: 'Оригинал', externalVideoId: 'a' }
  const second = { provider: 'rutube', voice: 'Оригинал', externalVideoId: 'a' }

  assert.strictEqual(streamId.dedupeKey(first), streamId.dedupeKey(second))
})

test('stream-id: a different voice of the same file is a separate stream', () => {
  const a = { provider: 'open', url: 'https://x/a.mp4', voice: 'Русский' }
  const b = { provider: 'open', url: 'https://x/a.mp4', voice: 'English' }

  assert.notStrictEqual(streamId.dedupeKey(a), streamId.dedupeKey(b))
})

test('stream-id: common.dedupe keeps two URL-less videos of one provider', () => {
  const list = common.dedupe([
    { provider: 'vk', voice: 'Оригинал', externalVideoId: '1_2' },
    { provider: 'vk', voice: 'Оригинал', externalVideoId: '1_3' }
  ])

  assert.strictEqual(list.length, 2)
})

test('stream-id: common.dedupe collapses one resolved stream returned twice', () => {
  const list = common.dedupe([
    { provider: 'p', url: 'https://x/a.mp4', voice: 'Ru' },
    { provider: 'p', url: 'https://x/a.mp4', voice: 'Ru' }
  ])

  assert.strictEqual(list.length, 1)
})

/* ------------------------------------------------------------------ */
/* VK URLs                                                            */
/* ------------------------------------------------------------------ */

test('vk-url: page URL with owner and video ids', () => {
  const parsed = vkUrl.parse('https://vk.com/video-20286388_456240654')

  assert.strictEqual(parsed.owner_id, -20286388)
  assert.strictEqual(parsed.video_id, 456240654)
  assert.strictEqual(parsed.canonical_key, 'vk:-20286388_456240654')
})

test('vk-url: vkvideo.ru short form', () => {
  const parsed = vkUrl.parse('https://vkvideo.ru/video-220754053_456239017')

  assert.strictEqual(parsed.owner_id, -220754053)
  assert.strictEqual(parsed.video_id, 456239017)
})

test('vk-url: query form ?z=video-1_2', () => {
  const parsed = vkUrl.parse('https://vk.com/video?z=video-1_2')

  assert.strictEqual(parsed.owner_id, -1)
  assert.strictEqual(parsed.video_id, 2)
})

test('vk-url: embed URL keeps hash when present', () => {
  const parsed = vkUrl.parse('https://vk.com/video_ext.php?oid=-1&id=2&hash=abc123')

  assert.strictEqual(parsed.owner_id, -1)
  assert.strictEqual(parsed.video_id, 2)
  assert.strictEqual(parsed.hash, 'abc123')
})

test('vk-url: bare id input', () => {
  const parsed = vkUrl.parse('-5_100')

  assert.strictEqual(parsed.owner_id, -5)
  assert.strictEqual(parsed.video_id, 100)
})

test('vk-url: rejects a foreign host', () => {
  assert.strictEqual(vkUrl.parse('https://example.com/video-1_2'), null)
})

test('vk-url: rejects a non-video path', () => {
  assert.strictEqual(vkUrl.parse('https://vk.com/mosfilm_official'), null)
})

test('vk-url: embedUrl only uses oid/id and an optional hash', () => {
  assert.strictEqual(vkUrl.embedUrl(-1, 2), 'https://vk.com/video_ext.php?oid=-1&id=2')
  assert.strictEqual(vkUrl.embedUrl(-1, 2, 'h'), 'https://vk.com/video_ext.php?oid=-1&id=2&hash=h')
})

test('vk-url: isVkHost recognises vk.com and vkvideo.ru only', () => {
  assert.strictEqual(vkUrl.isVkHost('vk.com'), true)
  assert.strictEqual(vkUrl.isVkHost('m.vk.com'), true)
  assert.strictEqual(vkUrl.isVkHost('vkvideo.ru'), true)
  assert.strictEqual(vkUrl.isVkHost('notvk.com'), false)
})

/* ------------------------------------------------------------------ */
/* Playback router                                                    */
/* ------------------------------------------------------------------ */

test('router: MP4 stream is native_mp4', () => {
  const info = router.classify({ url: 'https://x/a.mp4', type: 'mp4' })

  assert.strictEqual(info.mode, router.MODES.NATIVE_MP4)
})

test('router: HLS stream is native_hls', () => {
  const info = router.classify({ url: 'https://x/a.m3u8' })

  assert.strictEqual(info.mode, router.MODES.NATIVE_HLS)
})

test('router: VK embed is vk_embed', () => {
  const info = router.classify({ embedUrl: 'https://vk.com/video_ext.php?oid=-1&id=2', playbackMode: 'vk_embed' })

  assert.strictEqual(info.mode, router.MODES.VK_EMBED)
})

test('router: an untrusted embed host falls back to external', () => {
  const info = router.classify({ embedUrl: 'https://evil.example/embed', playbackMode: 'vk_embed', pageUrl: 'https://evil.example/page' })

  assert.strictEqual(info.mode, router.MODES.EXTERNAL)
  assert.ok(info.reasons.join(' ').indexOf('доверенных') > -1)
})

test('router: an HTML page is never a native stream', () => {
  const info = router.classify({ url: 'https://example.com/watch.html' })

  assert.strictEqual(info.mode, router.MODES.EXTERNAL)
  assert.notStrictEqual(info.mode, router.MODES.NATIVE_MP4)
})

test('router: HTTP is refused', () => {
  const info = router.classify({ url: 'http://example.com/a.mp4' })

  assert.strictEqual(info.mode, router.MODES.EXTERNAL)
})

test('router: DASH is not native without device support', () => {
  const info = router.classify({ url: 'https://x/a.mpd', type: 'dash' })

  assert.notStrictEqual(info.mode, router.MODES.NATIVE_DASH)
})

test('router: isTrustedEmbed only accepts known hosts', () => {
  assert.strictEqual(router.isTrustedEmbed('https://vk.com/video_ext.php?oid=-1&id=2'), true)
  assert.strictEqual(router.isTrustedEmbed('https://vkvideo.ru/video_ext.php?oid=-1&id=2'), true)
  assert.strictEqual(router.isTrustedEmbed('https://evil.example/x'), false)
})

/* ------------------------------------------------------------------ */
/* Lampa input adapter (Ошибка 2)                                     */
/* ------------------------------------------------------------------ */

test('lampa-input: nothing available returns none and false', () => {
  const saved = global.window

  global.window = {}

  try {
    assert.strictEqual(lampaInput.variant(), 'none')
    assert.strictEqual(lampaInput.supported(), false)
    assert.strictEqual(lampaInput.open({ value: 'x' }), false)
  } finally {
    global.window = saved
  }
})

test('lampa-input: callable API is used', () => {
  const saved = global.window
  let captured = null
  let received = ''

  global.window = {
    Lampa: {
      Input: function (options) { captured = options }
    }
  }

  try {
    assert.strictEqual(lampaInput.variant(), 'callable')

    const ok = lampaInput.open({ value: 'abc', onSearch: value => { received = value } })

    assert.strictEqual(ok, true)
    assert.strictEqual(captured.input, 'abc')

    captured.onSearch('typed')

    assert.strictEqual(received, 'typed')
  } finally {
    global.window = saved
  }
})

test('lampa-input: edit API is used on the verified Lampa version', () => {
  const saved = global.window
  let matched = ''
  let received = ''

  global.window = {
    Lampa: {
      Input: {
        edit: function (params, callback) {
          matched = params.value
          callback('result')
        }
      }
    }
  }

  try {
    assert.strictEqual(lampaInput.variant(), 'edit')

    const ok = lampaInput.open({ value: 'seed', onSearch: value => { received = value } })

    assert.strictEqual(ok, true)
    assert.strictEqual(matched, 'seed')
    assert.strictEqual(received, 'result')
  } finally {
    global.window = saved
  }
})

test('lampa-input: callback fires only once', () => {
  const saved = global.window
  let calls = 0

  global.window = {
    Lampa: {
      Input: { edit: (params, callback) => { callback('a'); callback('b') } }
    }
  }

  try {
    lampaInput.open({ onSearch: () => { calls++ } })

    assert.strictEqual(calls, 1)
  } finally {
    global.window = saved
  }
})

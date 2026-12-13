#!/usr/bin/env node
/**
 * TVSMART - VK Видео tests.
 *
 * These codify what was *actually* observed on 2026-12-13, so the docs and the
 * code cannot drift apart:
 *
 *   - a public VK URL parses to (owner_id, video_id, hash) and becomes an
 *     official embed, never a fabricated MP4;
 *   - vkvideo.ru and vk.com are both accepted;
 *   - the published index has real films with real durations, and each record
 *     carries the public access hash the embed needs;
 *   - a film is found by its card title and year, a wrong year is rejected,
 *     and a similar title is not auto-matched;
 *   - the official API still refuses a bare request without a token (that is
 *     exactly why discovery is a build-time index; see tools/build-vk-index.js).
 *
 * Network checks are optional and skip cleanly when offline.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const https = require('https')

const vkApi = require('../src/online/core/vk-api')
const vk = require('../src/online/providers/vk')
const router = require('../src/online/playback/router')
const index = require('../data/sources/vk-index.json')

const OFFLINE = process.env.TVSMART_OFFLINE === '1'

function request(url, options) {
  options = options || {}

  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: Object.assign({ 'User-Agent': 'tvsmart-test/1.2' }, options.headers || {})
    }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: body }))
    })

    req.on('error', reject)
    req.setTimeout(20000, () => req.destroy(new Error('timeout')))
  })
}

/* ------------------------------------------------------------------ */
/* URL parsing                                                        */
/* ------------------------------------------------------------------ */

test('vk: a public video URL parses to owner/video', () => {
  const parsed = vkApi.parse('https://vk.com/video-20286388_456240654')

  assert.strictEqual(parsed.owner_id, '-20286388')
  assert.strictEqual(parsed.video_id, '456240654')
  assert.strictEqual(parsed.canonical_key, 'vk:-20286388_456240654')
})

test('vk: vkvideo.ru is accepted', () => {
  const parsed = vkApi.parse('https://vkvideo.ru/video-20286388_456239942')

  assert.ok(parsed)
  assert.strictEqual(parsed.owner_id, '-20286388')
  assert.strictEqual(parsed.video_id, '456239942')
})

test('vk: an embed URL with hash keeps the hash', () => {
  const parsed = vkApi.parse('https://vk.com/video_ext.php?oid=-20286388&id=456239942&hash=abc123def456')

  assert.strictEqual(parsed.access_hash, 'abc123def456')
  assert.ok(/hash=abc123def456/.test(parsed.embed_url))
})

test('vk: a bare owner_id_video_id is accepted', () => {
  const parsed = vkApi.parse('-20286388_456239942')

  assert.strictEqual(parsed.owner_id, '-20286388')
  assert.strictEqual(parsed.video_id, '456239942')
})

test('vk: a foreign host is rejected', () => {
  assert.strictEqual(vkApi.parse('https://example.com/video-1_2'), null)
  assert.strictEqual(vkApi.parse('https://vk.com.evil.example/video-1_2'), null)
})

test('vk: embedUrl is exactly the official form, never a file', () => {
  const url = vkApi.embedUrl('-20286388', '456240654', 'abc')

  assert.strictEqual(url, 'https://vk.com/video_ext.php?oid=-20286388&id=456240654&hash=abc')
  assert.strictEqual(/\.mp4|\.m3u8/.test(url), false)
})

/* ------------------------------------------------------------------ */
/* Files -> streams                                                   */
/* ------------------------------------------------------------------ */

test('vk: real files become quality options, highest first', () => {
  const files = vkApi.filesOf({
    mp4_1080: 'https://ok30-3.vkuser.net/?a=1',
    mp4_720: 'https://ok30-3.vkuser.net/?a=2',
    mp4_480: 'https://ok30-3.vkuser.net/?a=3',
    hls: 'https://ok30-3.vkuser.net/video.m3u8?a=1'
  })

  assert.deepStrictEqual(files.map(f => f.quality), ['1080p', '720p', '480p', 'auto'])
  assert.strictEqual(files[0].height, 1080)
})

test('vk: a non-https file is not offered', () => {
  const files = vkApi.filesOf({ mp4_720: 'http://insecure.example/a.mp4' })

  assert.strictEqual(files.length, 0)
})

test('vk: a live, processing or upcoming record is not playable', () => {
  const base = { id: 1, owner_id: -1, files: { mp4_720: 'https://x.example/a.mp4' } }

  assert.strictEqual(vkApi.playable(base), true)
  assert.strictEqual(vkApi.playable(Object.assign({}, base, { live: 1 })), false)
  assert.strictEqual(vkApi.playable(Object.assign({}, base, { processing: 1 })), false)
  assert.strictEqual(vkApi.playable(Object.assign({}, base, { upcoming: 1 })), false)
  assert.strictEqual(vkApi.playable(Object.assign({}, base, { files: {} })), false)
})

test('vk: a media URL expiry is read so it is never cached past it', () => {
  assert.strictEqual(vkApi.expiresAt('https://x.example/?expires=1797640763791'), 1797640763791)
  assert.strictEqual(vkApi.expiresAt('https://x.example/'), 0)
})

/* ------------------------------------------------------------------ */
/* Provider                                                           */
/* ------------------------------------------------------------------ */

test('vk provider: a public URL becomes an embed, not a native file', async () => {
  const item = vk.itemFromUrl('https://vk.com/video-20286388_456240654')

  assert.ok(item)

  const streams = await vk.getStreams(item)

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].playbackMode, 'vk_embed')
  assert.strictEqual(streams[0].type, 'embed')
  assert.strictEqual(streams[0].url, undefined)
  assert.strictEqual(/\.mp4|\.m3u8/.test(streams[0].embedUrl), false)

  const info = router.classify(streams[0])

  assert.strictEqual(info.mode, router.MODES.VK_EMBED)
  assert.strictEqual(router.isNative(info.mode), false)
})

test('vk provider: an index film resolves to an embed with its access hash', async () => {
  const film = index.items.find(item => item.hash)

  if (!film) return

  const found = await vk.search({ title: film.title, year: film.year || undefined })

  assert.ok(found.length, 'index film not found: ' + film.title)

  const streams = await vk.getStreams(found[0])

  assert.strictEqual(streams.length, 1)
  assert.ok(/hash=/.test(streams[0].embedUrl), 'embed must carry the access hash')
  assert.strictEqual(streams[0].playbackMode, 'vk_embed')
})

test('vk provider: a wrong year is rejected, not guessed', async () => {
  const film = index.items.find(item => item.year > 1900)

  if (!film) return

  const found = await vk.search({ title: film.title, year: film.year + 30 })

  assert.strictEqual(found.length, 0)
})

test('vk provider: a similar title is not auto-matched', async () => {
  const film = index.items.find(item => item.title.length > 4 && item.year > 1900)

  if (!film) return

  const found = await vk.search({ title: film.title + ' 2' })

  assert.strictEqual(found.length, 0)
})

test('vk provider: getSeasons is empty because group videos are films', async () => {
  assert.deepStrictEqual(await vk.getSeasons({}), [])
  assert.deepStrictEqual(await vk.getEpisodes({}), [])
})

/* ------------------------------------------------------------------ */
/* Index data                                                         */
/* ------------------------------------------------------------------ */

test('vk-index: every record has real coordinates and a duration', () => {
  assert.ok(index.items.length > 0, 'index is empty')

  for (const item of index.items) {
    assert.ok(/^-?\d+$/.test(String(item.owner_id)), 'owner_id: ' + item.owner_id)
    assert.ok(/^\d+$/.test(String(item.id)), 'video id: ' + item.id)
    assert.ok(Number(item.duration) >= 50 * 60, item.title + ' duration ' + item.duration)
    assert.strictEqual(item.embed_url.indexOf('https://vk.com/video_ext.php?'), 0)
  }
})

test('vk-index: no temporary MP4/HLS URL is published', () => {
  const text = JSON.stringify(index)

  assert.strictEqual(/vkuser\.net|okcdn\.ru|\.mp4/.test(text), false, 'a short-lived media URL leaked into the index')
})

test('vk-index: every record carries a public access hash for the embed', () => {
  for (const item of index.items) {
    assert.ok(item.hash, 'no hash: ' + item.title)
    assert.ok(/hash=/.test(item.embed_url), 'embed without hash: ' + item.title)
  }
})

/* ------------------------------------------------------------------ */
/* Live checks (optional)                                             */
/* ------------------------------------------------------------------ */

test('vk live: the API still refuses a bare request without a token', { skip: OFFLINE }, async () => {
  const response = await request('https://api.vk.com/method/utils.resolveScreenName?v=5.199&screen_name=mosfilm_official')

  assert.strictEqual(response.status, 200)

  const data = JSON.parse(response.body)

  assert.ok(data.error, 'VK must refuse without a token')
  assert.strictEqual(data.error.error_code, 15)
  assert.ok(/token/i.test(data.error.error_msg))
})

test('vk live: the control embed page is reachable', { skip: OFFLINE }, async () => {
  const response = await request('https://vk.com/video_ext.php?oid=-20286388&id=456239942', {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36' }
  })

  assert.strictEqual(response.status, 200)
  assert.ok(response.body.length > 5000, 'embed page is suspiciously small')
})

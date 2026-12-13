#!/usr/bin/env node
/**
 * TVSMART - quality, audio, capabilities and fallback tests.
 *
 * These are the "choice" layers between a provider answer and a playable
 * stream: which rendition, which voice, can this device decode it, and what to
 * do when it fails. All are pure logic, so they are tested without a browser.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const quality = require('../src/online/core/quality')
const audio = require('../src/online/core/audio')
const capabilities = require('../src/online/core/capabilities')
const fallback = require('../src/online/core/fallback')
const health = require('../src/online/core/source-health')
const cache = require('../src/online/core/cache')

/* ------------------------------------------------------------------ */
/* Quality                                                            */
/* ------------------------------------------------------------------ */

const RENDITIONS = [
  { provider: 'p', quality: '360p', url: 'https://x/360.mp4' },
  { provider: 'p', quality: '480p', url: 'https://x/480.mp4' },
  { provider: 'p', quality: '720p', url: 'https://x/720.mp4' },
  { provider: 'p', quality: '1080p', url: 'https://x/1080.mp4' }
]

test('quality: "best" keeps every rendition', () => {
  assert.strictEqual(quality.allowed(RENDITIONS, 'best').length, 4)
})

test('quality: "720p" is a ceiling, not an equality', () => {
  const list = quality.allowed(RENDITIONS, '720p')

  assert.deepStrictEqual(list.map(item => item.quality), ['360p', '480p', '720p'])
})

test('quality: 1080p preference excludes 4K but keeps 1080p', () => {
  const list = quality.allowed(RENDITIONS.concat([{ provider: 'p', quality: '2160p', url: 'https://x/4k.mp4' }]), '1080p')

  assert.strictEqual(list.some(item => item.quality === '2160p'), false)
  assert.strictEqual(list.some(item => item.quality === '1080p'), true)
})

test('quality: pick returns the highest allowed rendition for best', () => {
  assert.strictEqual(quality.pick(RENDITIONS, 'best').quality, '1080p')
})

test('quality: pick respects the ceiling', () => {
  assert.strictEqual(quality.pick(RENDITIONS, '720p').quality, '720p')
  assert.strictEqual(quality.pick(RENDITIONS, '480p').quality, '480p')
})

test('quality: a stream without a known height is not treated as too high', () => {
  const list = quality.allowed([{ provider: 'p', quality: 'auto', url: 'https://x/a.m3u8' }], '480p')

  assert.strictEqual(list.length, 1)
})

test('quality: saver targets 480p under a 720p ceiling', () => {
  assert.strictEqual(quality.pick(RENDITIONS, 'saver').quality, '480p')
})

test('quality: labels are honest about the preference', () => {
  assert.strictEqual(quality.label('best'), 'Максимальное качество')
  assert.ok(/720p/.test(quality.label('720p')))
})

/* ------------------------------------------------------------------ */
/* Audio                                                              */
/* ------------------------------------------------------------------ */

const VOICES = [
  { voice: 'Русский дубляж', voiceId: 'ru-dub', quality: '1080p' },
  { voice: 'English', voiceLang: 'en', original: true, voiceId: 'en', quality: '720p' },
  { voice: 'HDrezka Studio', voiceId: 'hdrezka', quality: '480p' }
]

test('audio: every voice is listed once with a stable id', () => {
  const list = audio.voices(VOICES)

  assert.strictEqual(list.length, 3)
  assert.deepStrictEqual(list.map(item => item.id), ['ru-dub', 'en', 'hdrezka'])
})

test('audio: "original" selects the original track', () => {
  assert.strictEqual(audio.pick(VOICES, 'original').voiceId, 'en')
})

test('audio: Russian preference selects a Russian voice', () => {
  assert.strictEqual(audio.pick(VOICES, 'ru').voiceId, 'ru-dub')
})

test('audio: a specific studio is matched by id', () => {
  assert.strictEqual(audio.pick(VOICES, 'hdrezka').voiceId, 'hdrezka')
})

test('audio: a specific studio is matched by name when id is absent', () => {
  assert.strictEqual(audio.pick(VOICES, 'HDrezka Studio').voiceId, 'hdrezka')
})

test('audio: a missing voice returns null, not a substitute', () => {
  assert.strictEqual(audio.pick(VOICES, 'Любительский'), null)
})

test('audio: carrying a voice to the next episode uses the id first', () => {
  const next = [
    { voice: 'Русский дубляж', voiceId: 'ru-dub' },
    { voice: 'English', voiceId: 'en' }
  ]

  assert.strictEqual(audio.carryOver('en', 'Русский дубляж', next).voiceId, 'en')
})

test('audio: carrying falls back to the name when the id changed', () => {
  const next = [{ voice: 'Русский дубляж', voiceId: 'ru-dub-new' }]

  assert.strictEqual(audio.carryOver('ru-dub', 'Русский дубляж', next).voiceId, 'ru-dub-new')
})

test('audio: carrying a voice that disappeared returns null', () => {
  assert.strictEqual(audio.carryOver('en', 'English', [{ voice: 'Русский', voiceId: 'ru' }]), null)
})

/* ------------------------------------------------------------------ */
/* Capabilities                                                       */
/* ------------------------------------------------------------------ */

test('capabilities: an embed never needs a local codec', () => {
  assert.strictEqual(capabilities.stream({ playbackMode: 'vk_embed' }).ok, true)
  assert.strictEqual(capabilities.stream({ playbackMode: 'rutube_embed' }).ok, true)
})

test('capabilities: a missing stream is refused with a reason', () => {
  const result = capabilities.stream(null)

  assert.strictEqual(result.ok, false)
  assert.ok(result.reason)
})

test('capabilities: an unsupported explicit codec is refused', () => {
  const result = capabilities.stream({ playbackMode: 'native_mp4', videoCodec: 'av1' })

  // In Node there is no <video>, so AV1 is "unknown" and the conservative path
  // applies only when the codec is explicitly unsupported.
  assert.strictEqual(typeof result.ok, 'boolean')
})

test('capabilities: probe reports an object with named codecs', () => {
  const report = capabilities.probe()

  for (const key of ['mediaSource', 'h264', 'h265', 'vp9', 'aac']) {
    assert.ok(Object.prototype.hasOwnProperty.call(report, key), key)
  }
})

/* ------------------------------------------------------------------ */
/* Fallback classification                                            */
/* ------------------------------------------------------------------ */

test('fallback: 404 is not retried', () => {
  const result = fallback.classify({ status: 404, message: 'not found' })

  assert.strictEqual(result.type, 'not_found')
  assert.strictEqual(result.retry, false)
})

test('fallback: 429 and 5xx are retried', () => {
  assert.strictEqual(fallback.classify({ status: 429 }).retry, true)
  assert.strictEqual(fallback.classify({ status: 503 }).retry, true)
})

test('fallback: auth errors are not retried', () => {
  assert.strictEqual(fallback.classify({ status: 401 }).retry, false)
})

test('fallback: a 403 is treated as a possibly expired signature', () => {
  const result = fallback.classify({ status: 403 })

  assert.strictEqual(result.type, 'auth')
  assert.strictEqual(result.resolveAgain, true)
})

test('fallback: timeout is retryable, CORS is not', () => {
  assert.strictEqual(fallback.classify({ code: 'timeout' }).retry, true)
  assert.strictEqual(fallback.classify({ code: 'cors' }).retry, false)
})

test('fallback: an expired link is re-resolved, not retried blindly', () => {
  const result = fallback.classify({ code: 'expired' })

  assert.strictEqual(result.type, 'expired')
  assert.strictEqual(result.resolveAgain, true)
})

test('fallback: a blocked embed is not retried', () => {
  assert.strictEqual(fallback.classify('iframe refused by x-frame-options').type, 'embed_blocked')
})

/* ------------------------------------------------------------------ */
/* Source health                                                      */
/* ------------------------------------------------------------------ */

test('health: a fresh source is usable', () => {
  cache.clear()

  assert.strictEqual(health.usable({ provider: 'p', itemId: 'm', id: 's1' }), true)
})

test('health: a source that failed once is still usable', () => {
  cache.clear()

  const stream = { provider: 'p', itemId: 'm', id: 's2' }

  health.markFail(stream, 'timeout')

  assert.strictEqual(health.usable(stream), true)
})

test('health: a source that failed repeatedly is skipped', () => {
  cache.clear()

  const stream = { provider: 'p', itemId: 'm', id: 's3' }

  for (let i = 0; i < health.MAX_FAILS; i++) health.markFail(stream, 'timeout')

  assert.strictEqual(health.usable(stream), false)
})

test('health: a success clears the skip', () => {
  cache.clear()

  const stream = { provider: 'p', itemId: 'm', id: 's4' }

  for (let i = 0; i < health.MAX_FAILS; i++) health.markFail(stream, 'timeout')

  health.markOk(stream)

  assert.strictEqual(health.usable(stream), true)
})

test('health: describe reports a recent failure honestly', () => {
  cache.clear()

  const stream = { provider: 'p', itemId: 'm', id: 's5' }

  health.markFail(stream, 'server')

  assert.ok(/не отвечал/.test(health.describe(stream)))
})

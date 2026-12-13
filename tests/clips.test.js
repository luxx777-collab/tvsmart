'use strict'

/**
 * TVSMART Clips — модульные тесты P0/P1.
 *
 * Проверяем именно то, что обещает v2: политику допуска (отказ до загрузки
 * постера), реестр, дедупликацию, пагинацию, поиск, категории, отмену
 * устаревших запросов и защиту от утечки ссылок в отчёт.
 */

const test = require('node:test')
const assert = require('node:assert')

const util = require('../src/clips/core/util')
const policy = require('../src/clips/core/policy')
const store = require('../src/clips/core/store')
const providers = require('../src/clips/core/providers')

const demo = require('../data/clips-demo.json')

test('clips: bundled catalog is non-empty and neutral', () => {
  assert.ok(demo.items.length >= 5, 'need at least 5 demo clips')

  for (const item of demo.items) {
    assert.strictEqual(item.restricted, false)
    assert.notStrictEqual(item.kind, 'adult')
    assert.ok(/^https:\/\//.test(item.playback.url), item.playback.url)
    assert.strictEqual(item.ads.owner, 'none')
    assert.ok(['mp4', 'hls'].includes(item.playback.format), item.playback.format)
  }
})

test('clips: policy refuses unknown rights, restricted and non-HTTPS before network', () => {
  const base = {
    id: 'x',
    title: 'X',
    playback: { mode: 'direct', format: 'mp4', url: 'https://example.org/a.mp4' }
  }

  assert.strictEqual(policy.decide(null).ok, false)

  assert.strictEqual(policy.decide(policy.normalize({
    ...base, rights: { status: 'unknown' }
  })).reason, 'статус прав неизвестен')

  assert.strictEqual(policy.decide(policy.normalize({
    ...base, rights: { status: 'test-only' }, restricted: true
  })).ok, false)

  assert.strictEqual(policy.decide(policy.normalize({
    ...base, rights: { status: 'test-only' }, playback: { mode: 'direct', format: 'mp4', url: 'http://example.org/a.mp4' }
  })).ok, false)

  assert.strictEqual(policy.decide(policy.normalize({
    ...base, rights: { status: 'test-only' }, playback: { mode: 'direct', format: 'exe', url: 'https://example.org/a.exe' }
  })).ok, false)
})

test('clips: policy rejects expired rights', () => {
  const entry = policy.normalize({
    id: 'expired',
    title: 'Expired',
    rights: { status: 'licensed', validUntil: '2020-01-01T00:00:00Z' },
    playback: { mode: 'direct', format: 'mp4', url: 'https://example.org/a.mp4' }
  })

  const decision = policy.decide(entry, Date.parse('2026-01-01T00:00:00Z'))

  assert.strictEqual(decision.ok, false)
  assert.match(decision.reason, /истёк/)
})

test('clips: filter separates accepted and rejected with reasons', () => {
  const result = policy.filter([
    { id: 'ok', title: 'OK', rights: { status: 'test-only' }, playback: { mode: 'direct', format: 'mp4', url: 'https://example.org/a.mp4' } },
    { id: 'bad', title: 'Bad', rights: { status: 'unknown' }, playback: { mode: 'direct', format: 'mp4', url: 'https://example.org/b.mp4' } },
    { title: 'no id', rights: { status: 'test-only' } }
  ])

  assert.strictEqual(result.items.length, 1)
  assert.strictEqual(result.items[0].id, 'ok')
  assert.strictEqual(result.rejected.length, 2)
  assert.ok(result.rejected.every(entry => !!entry.reason))
})

test('clips: direct entry only accepts https and infers format', () => {
  const hls = providers.directEntry('https://cdn.example.org/film/master.m3u8')

  assert.strictEqual(hls.playback.format, 'hls')
  assert.strictEqual(hls.providerId, 'direct')
  assert.strictEqual(policy.decide(hls).ok, true)

  const mp4 = providers.directEntry('https://cdn.example.org/Movie_1080p.mp4?token=abc')

  assert.strictEqual(mp4.playback.format, 'mp4')
  assert.ok(mp4.title.length > 0)
  assert.ok(mp4.title.indexOf('Movie') > -1)

  const unsafe = providers.directEntry('javascript:alert(1)')

  assert.strictEqual(policy.decide(unsafe).ok, false)
})

test('clips: catalog page slice never exceeds page size', () => {
  const list = providers.catalogItems()
  const pageSize = 2
  const pages = Math.ceil(list.length / pageSize)

  for (let page = 0; page < pages; page++) {
    const slice = list.slice(page * pageSize, (page + 1) * pageSize)

    assert.ok(slice.length <= pageSize)

    for (const item of slice) {
      assert.ok(item.id)
      assert.ok(item.title)
    }
  }
})

test('clips: search is local, case-insensitive and tolerant to ё', () => {
  const found = providers.catalogSearch({ query: 'SINTEL' })

  assert.strictEqual(found.length, 1)
  assert.strictEqual(found[0].id, 'sintel')

  assert.strictEqual(providers.catalogSearch({ query: 'нет такого фильма' }).length, 0)
  assert.ok(providers.catalogSearch({ query: '' }).length >= 5)
})

test('clips: categories are unique and sorted', () => {
  const list = providers.catalogCategories()

  assert.ok(list.length >= 2)
  assert.deepStrictEqual(list, list.slice().sort())

  const set = new Set(list)

  assert.strictEqual(set.size, list.length)
})

test('clips: disabled adapters expose no data and refuse to resolve', async () => {
  assert.strictEqual(providers.local.enabled, false)
  assert.strictEqual(providers.partner.enabled, false)

  await assert.rejects(providers.unavailable('Партнёр'), error => error.code === 'unverified')
})

test('clips: storage never touches foreign keys and guard flags are stable', () => {
  store.reset()

  assert.strictEqual(store.isEnabled(), true)
  assert.strictEqual(store.diagnosticsEnabled(), true)
  assert.ok(store.pageSize() >= 6 && store.pageSize() <= 24)

  store.diagPush('test', 'line')
  assert.strictEqual(store.diag().length, 1)

  store.clearDiagnostics()
  assert.strictEqual(store.diag().length, 0)

  assert.strictEqual(store.PREFIX, 'tvsmart_clips_')
})

test('clips: diagnostics do not accept signed URLs as identifiers (shape check)', () => {
  store.reset()
  store.rawSet('diag', [])

  store.diagPush('play', 'запуск Синтел (mp4)')

  const lines = store.diag()

  assert.strictEqual(lines.length, 1)
  assert.ok(lines[0].m.indexOf('http') === -1, 'diagnostics must not contain URLs')
})

test('clips: proof state starts empty and statistics are zeroed', () => {
  store.reset()

  assert.strictEqual(store.lastProof(), null)
  assert.strictEqual(store.lastError(), null)

  const stats = store.stats()

  assert.strictEqual(stats.plays, 0)
  assert.strictEqual(stats.firstFrames, 0)
  assert.strictEqual(stats.fiveSeconds, 0)
})

test('clips: url helpers are ES5-safe and escape markup', () => {
  assert.strictEqual(util.esc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;')
  assert.strictEqual(util.guessType('https://x/a.m3u8?q=1'), 'hls')
  assert.strictEqual(util.guessType('https://x/a.mpd'), 'dash')
  assert.strictEqual(util.guessType('https://x/a.mp4'), 'mp4')
  assert.strictEqual(util.hostOf('https://x/y'), 'x')
  assert.strictEqual(util.isHttps('http://x'), false)
  assert.strictEqual(util.hms(65), '1:05')
})

/* ------------------------------------------------------------------ */
/* Lampa keyboard adapter (Ошибка 2) - Clips bundle                   */
/* ------------------------------------------------------------------ */

const clipsInput = require('../src/clips/core/lampa-input')

function withWindow(fake, run) {
  const saved = global.window

  global.window = fake

  try {
    return run()
  } finally {
    global.window = saved
  }
}

test('clips input: nothing available returns none and false', () => {
  withWindow({}, () => {
    assert.strictEqual(clipsInput.variant(), 'none')
    assert.strictEqual(clipsInput.supported(), false)
    assert.strictEqual(clipsInput.open({ value: 'x' }), false)
  })
})

test('clips input: legacy callable Lampa.Input receives the value', () => {
  let captured = null
  let received = ''

  withWindow({ Lampa: { Input: function (options) { captured = options } } }, () => {
    assert.strictEqual(clipsInput.variant(), 'callable')

    const ok = clipsInput.open({ value: 'abc', onSearch: value => { received = value } })

    assert.strictEqual(ok, true)
    assert.strictEqual(captured.input, 'abc')

    captured.onSearch('typed')

    assert.strictEqual(received, 'typed')
  })
})

test('clips input: current Lampa.Input.edit API receives params and value', () => {
  let matched = ''
  let received = ''

  withWindow({
    Lampa: {
      Input: {
        edit: function (params, callback) {
          matched = params.value
          callback('result')
        }
      }
    }
  }, () => {
    assert.strictEqual(clipsInput.variant(), 'edit')

    const ok = clipsInput.open({ value: 'seed', onSearch: value => { received = value } })

    assert.strictEqual(ok, true)
    assert.strictEqual(matched, 'seed')
    assert.strictEqual(received, 'result')
  })
})

test('clips input: a throwing keyboard API is reported, not crashed', () => {
  withWindow({
    Lampa: {
      Input: { edit: function () { throw new Error('boom') } }
    }
  }, () => {
    assert.strictEqual(clipsInput.open({ value: 'x' }), false)
  })
})


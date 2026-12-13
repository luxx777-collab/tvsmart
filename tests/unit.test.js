'use strict'

const test = require('node:test')
const assert = require('node:assert')

const util = require('../src/online/core/util')
const rank = require('../src/online/core/rank')
const manifest = require('../src/online/core/manifest')
const store = require('../src/online/core/store')

const demo = require('../src/online/providers/demo')
const catalog = require('../src/online/providers/catalog')
const direct = require('../src/online/providers/direct')
const lampac = require('../src/online/providers/lampac')
const partner = require('../src/online/providers/partner')

test('util: escaping never allows raw HTML', () => {
  assert.strictEqual(util.esc('<b>&"\'</b>'), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;')
  assert.strictEqual(util.esc(null), '')
  assert.strictEqual(util.text('', 'Нет данных'), 'Нет данных')
})

test('util: quality labels and ranks', () => {
  assert.strictEqual(util.qualityRank('1080p'), 1080)
  assert.strictEqual(util.qualityRank('Full HD'), 1080)
  assert.strictEqual(util.qualityRank('4K'), 2160)
  assert.strictEqual(util.qualityRank('2K'), 1080)
  assert.strictEqual(util.qualityRank('SD'), 480)
  assert.strictEqual(util.qualityLabel(1920), '1080p')
  assert.strictEqual(util.qualityLabel(1280), '1080p')
  assert.strictEqual(util.qualityLabel(720), '720p')
  assert.strictEqual(util.qualityLabel(0), 'auto')
})

test('util: time formatting', () => {
  assert.strictEqual(util.hms(0), '0:00')
  assert.strictEqual(util.hms(65), '1:05')
  assert.strictEqual(util.hms(3661), '1:01:01')
  assert.strictEqual(util.humanDuration(90), '2 мин')
})

test('util: title from URL stays readable', () => {
  assert.strictEqual(util.titleFromUrl('https://example.com/My_Movie-1080p.mp4?x=1'), 'My Movie-1080p')
  assert.strictEqual(util.hostOf('https://example.com/a'), 'example.com')
  assert.strictEqual(util.guessType('https://example.com/a.m3u8?t=1'), 'hls')
})

test('rank: weights sum to exactly 1', () => {
  const sum = Object.keys(rank.WEIGHTS).reduce((total, key) => total + rank.WEIGHTS[key], 0)

  assert.ok(Math.abs(sum - 1) < 1e-9, `weights sum ${sum}`)
})

test('rank: better quality wins with equal inputs', () => {
  const streams = [
    { id: 'sd', provider: 'demo', url: 'https://x/1.mp4', quality: '480p' },
    { id: 'hd', provider: 'demo', url: 'https://x/2.mp4', quality: '1080p' }
  ]

  const sorted = rank.rank(streams, {})

  assert.strictEqual(sorted[0].id, 'hd')
  assert.ok(sorted[0].rank.score >= sorted[1].rank.score)
})

test('rank: previous choice and no-ads add points', () => {
  const streams = [
    { id: 'a', provider: 'demo', url: 'https://x/a.mp4', quality: '720p', ads: true },
    { id: 'b', provider: 'demo', url: 'https://x/b.mp4', quality: '720p', ads: false }
  ]

  const plain = rank.rank(streams, {})
  const previous = rank.rank(streams, { lastStreamId: 'a' })
  const scoreOf = (list, id) => list.find(item => item.id === id).rank.score

  assert.ok(scoreOf(plain, 'b') > scoreOf(plain, 'a'))
  assert.ok(scoreOf(previous, 'a') > scoreOf(plain, 'a'))
})

test('rank: preferred 720p beats 1080p on quality component', () => {
  const sd = { id: 'sd', provider: 'demo', url: 'https://x/1.mp4', quality: '720p' }
  const hd = { id: 'hd', provider: 'demo', url: 'https://x/2.mp4', quality: '1080p' }

  const sorted = rank.rank([sd, hd], { quality: '720p' })

  assert.strictEqual(sorted[0].id, 'sd')
})

test('rank: explain contains all six components', () => {
  const sorted = rank.rank([{ id: 'a', provider: 'demo', url: 'https://x/a.mp4', quality: '720p' }], {})
  const text = rank.explain(sorted[0])

  for (const part of ['успех', 'скорость', 'озвучка', 'качество', 'без рекламы', 'прошлый выбор']) {
    assert.ok(text.indexOf(part) > -1, `missing ${part}`)
  }
})

test('manifest: parses a real Mux master playlist', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2149280,RESOLUTION=1280x720,NAME="720"',
    'url_0/193039199_mp4_h264_aac_hd_7.m3u8',
    '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=6221600,RESOLUTION=1920x1080,NAME="1080"',
    'url_8/193039199_mp4_h264_aac_fhd_7.m3u8'
  ].join('\n')

  const variants = manifest.parseMaster(playlist, 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8')

  assert.strictEqual(variants.length, 2)
  assert.strictEqual(variants[0].height, 1080)
  assert.strictEqual(variants[0].label, '1080p')
  assert.strictEqual(variants[0].url, 'https://test-streams.mux.dev/x36xhzz/url_8/193039199_mp4_h264_aac_fhd_7.m3u8')
})

test('manifest: media playlist summary and encryption flag', () => {
  const media = manifest.parseMedia([
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
    '#EXTINF:5,',
    'a.ts',
    '#EXTINF:5,',
    'b.ts'
  ].join('\n'))

  assert.strictEqual(media.segments, 2)
  assert.strictEqual(media.target, 6)
  assert.strictEqual(media.encrypted, true)
  assert.strictEqual(media.duration, 10)
})

test('manifest: quality map is built only for multiple labels', () => {
  const one = manifest.qualityMap([{ quality: '720p', url: 'https://x/a.m3u8' }])

  assert.strictEqual(one, null)

  const many = manifest.qualityMap([
    { quality: '1080p', url: 'https://x/a.m3u8' },
    { quality: '720p', url: 'https://x/b.m3u8' }
  ])

  assert.deepStrictEqual(many, { '1080p': 'https://x/a.m3u8', '720p': 'https://x/b.m3u8' })
})

test('demo: three real open items, all HTTPS', async () => {
  const items = await demo.search({ title: 'Big Buck Bunny' })

  assert.ok(items.length >= 1)

  const all = demo._items()

  assert.strictEqual(all.length, 3)

  for (const item of all) {
    assert.ok(item.streams.length > 0)
    for (const stream of item.streams) assert.ok(/^https:\/\//.test(stream.url), stream.url)
  }
})

test('demo: Elephants Dream resolves without network', async () => {
  const items = await demo.search({ title: 'Elephants Dream' })

  assert.strictEqual(items.length, 1)

  const streams = await demo.getStreams(items[0])

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].type, 'mp4')
  assert.strictEqual(streams[0].provider, 'demo')
  assert.ok(streams[0].url.indexOf('archive.org/download/ElephantsDream/') > -1)
})

test('demo: no studio content is bundled', () => {
  const all = demo._items()
  const allowed = ['media.w3.org', 'test-streams.mux.dev', 'archive.org']

  for (const item of all) {
    for (const stream of item.streams) {
      assert.ok(allowed.indexOf(util.hostOf(stream.url)) > -1, stream.url)
    }
  }
})

test('catalog: every item has a license, a source page and HTTPS streams', () => {
  const items = catalog.list()

  assert.ok(items.length >= 8, `only ${items.length} items`)

  for (const item of items) {
    assert.ok(item.title, 'title')
    assert.ok(item.license, 'license ' + item.title)
    assert.ok(item.licenseUrl, 'license url ' + item.title)
    assert.ok(/^https:\/\//.test(item.sourceUrl), 'source ' + item.title)
    assert.ok(/^https:\/\//.test(item.poster), 'poster ' + item.title)
    assert.ok(item.description.length > 20, 'description ' + item.title)

    for (const stream of item.streams) assert.ok(/^https:\/\//.test(stream.url), stream.url)
  }
})

test('catalog: search by title returns real entries', async () => {
  const big = await catalog.search({ title: 'Big Buck Bunny' })

  assert.ok(big.length >= 2)

  const sintel = await catalog.search({ original_title: 'Sintel' })

  assert.strictEqual(sintel.length, 1)
  assert.strictEqual(sintel[0].year, 2010)
})

test('catalog: streams are normalized and keep license metadata', async () => {
  const items = catalog.list()
  const bbb = items.find(item => item.id === 'open-bbb-720')
  const streams = await catalog.getStreams(bbb)

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].provider, 'open')
  assert.strictEqual(streams[0].quality, '360p')
  assert.strictEqual(streams[0].type, 'mp4')
  assert.strictEqual(streams[0].ads, false)
})

test('direct: HTTPS only, quality is taken from the file name', async () => {
  const item = direct.itemFromUrl('https://example.com/Film_1080p.mp4')

  assert.strictEqual(item.provider, 'direct')
  assert.strictEqual(item.streams[0].quality, '1080p')
  assert.strictEqual(item.streams[0].type, 'mp4')

  await assert.rejects(
    direct.getStreams(direct.itemFromUrl('http://example.com/Film.mp4')),
    /HTTPS/
  )

  assert.deepStrictEqual(await direct.getStreams(direct.itemFromUrl('')), [])
})

test('lampac and partner stay disabled and refuse unverified data', async () => {
  assert.strictEqual(lampac.enabled, false)
  assert.strictEqual(partner.enabled, false)

  await assert.rejects(lampac.search({ title: 'x' }), error => error.code === 'unverified')
  await assert.rejects(partner.getStreams({ id: '1' }), error => error.code === 'unverified')
})

test('store: history is keyed by provider and item, newest first', () => {
  store.historyClear()
  store.historySet({
    key: store.historyKey('demo', 'a'),
    provider: 'demo',
    itemId: 'a',
    title: 'A',
    position: 42,
    duration: 100
  })

  const entry = store.historyGet('demo', 'a')

  assert.strictEqual(entry.position, 42)
  assert.strictEqual(store.historyCount(), 1)
  assert.strictEqual(store.historyList()[0].title, 'A')
})

test('store: playback statistics are aggregated', () => {
  store.statsClear()

  const stream = { id: 's1', provider: 'demo', url: 'https://x/s1.mp4' }

  store.statsSuccess(stream, 900)
  store.statsSuccess(stream, 1100)
  store.statsFailure(stream, 5000)

  const stats = store.statsGet(stream)

  assert.strictEqual(stats.ok, 2)
  assert.strictEqual(stats.fail, 1)
  assert.strictEqual(stats.avg, 1000)
})

test('store: diagnostics are capped', () => {
  store.clearDiagnostics()

  for (let i = 0; i < 100; i++) store.diagPush('test', 'line ' + i)

  assert.strictEqual(store.diag().length, 60)
})

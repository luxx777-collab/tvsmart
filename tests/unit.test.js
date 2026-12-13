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
    { provider: 'p', itemId: 'm', voice: 'Ru', quality: '1080p', url: 'https://x/a.m3u8' },
    { provider: 'p', itemId: 'm', voice: 'Ru', quality: '720p', url: 'https://x/b.m3u8' }
  ])

  assert.deepStrictEqual(many, { '1080p': 'https://x/a.m3u8', '720p': 'https://x/b.m3u8' })
})

test('manifest: quality map never merges a different provider or voice (Ошибка 5.6)', () => {
  // Source A: 720p, Russian voice. Source B: 1080p, English voice.
  const a = { provider: 'archive', itemId: 'sita', voice: 'Русская', quality: '720p', url: 'https://a/sita-720.mp4' }
  const b = { provider: 'rutube', itemId: 'sita', voice: 'English', quality: '1080p', url: 'https://b/sita-1080.mp4' }

  // Playing A must not offer B's quality at all.
  assert.strictEqual(manifest.qualityMap([a, b], a), null)

  // Playing B must not offer A's quality at all.
  assert.strictEqual(manifest.qualityMap([a, b], b), null)
})

test('manifest: quality map switches only inside the same source family', () => {
  const a720 = { provider: 'archive', itemId: 'sita', voice: 'Русская', quality: '720p', url: 'https://a/720.mp4' }
  const a1080 = { provider: 'archive', itemId: 'sita', voice: 'Русская', quality: '1080p', url: 'https://a/1080.mp4' }
  const b1080 = { provider: 'rutube', itemId: 'sita', voice: 'English', quality: '1080p', url: 'https://b/1080.mp4' }

  const map = manifest.qualityMap([a720, a1080, b1080], a720)

  assert.deepStrictEqual(Object.keys(map).sort(), ['1080p', '720p'])
  assert.strictEqual(map['1080p'], 'https://a/1080.mp4')
  assert.strictEqual(map['720p'], 'https://a/720.mp4')
})

test('manifest: quality map keeps editions and episodes apart', () => {
  const original = { provider: 'p', itemId: 'm', editionId: 'original', episode: 1, voice: 'Ru', quality: '720p', url: 'https://x/o-720.mp4' }
  const director = { provider: 'p', itemId: 'm', editionId: 'director', episode: 1, voice: 'Ru', quality: '1080p', url: 'https://x/d-1080.mp4' }
  const nextEpisode = { provider: 'p', itemId: 'm', editionId: 'original', episode: 2, voice: 'Ru', quality: '1080p', url: 'https://x/e2-1080.mp4' }

  assert.strictEqual(manifest.qualityMap([original, director, nextEpisode], original), null)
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

  assert.ok(items.length >= 10, `only ${items.length} items`)

  for (const item of items) {
    assert.ok(item.title, 'title')
    assert.ok(item.poster, 'poster ' + item.title)
    assert.ok(/^https:\/\//.test(item.poster), 'poster ' + item.title)
    assert.ok((item.sources || []).length > 0, 'sources ' + item.title)

    for (const source of item.sources) {
      assert.ok(source.license, 'license ' + item.title)
      assert.ok(source.license_url, 'license url ' + item.title)
      assert.ok(/^https:\/\//.test(source.page_url), 'source page ' + item.title)
      if (source.url) assert.ok(/^https:\/\//.test(source.url), source.url)
    }
  }
})

test('catalog: search by title returns real entries', async () => {
  const big = await catalog.search({ title: 'Big Buck Bunny', year: '2008' })

  assert.ok(big.length >= 1)

  const sintel = await catalog.search({ original_title: 'Sintel', year: '2010' })

  assert.strictEqual(sintel.length, 1)
  assert.strictEqual(sintel[0].year, 2010)
})

test('catalog: Sintel 2026 does not match Sintel 2010', async () => {
  const found = await catalog.search({ title: 'Sintel', year: '2026' })

  assert.strictEqual(found.length, 0)
})

test('catalog: Steel 1997 does not match Tears of Steel 2012', async () => {
  const found = await catalog.search({ title: 'Steel', year: '1997' })

  assert.strictEqual(found.length, 0)
})

test('catalog: partial matches are offered manually, never as confident', () => {
  const manual = catalog.searchManual({ title: 'Steel', year: '1997' })
  const confident = manual.filter(item => !item.match.partial)

  assert.strictEqual(confident.length, 0)
})

test('catalog: Sita Sings the Blues has all three real qualities', async () => {
  const items = catalog.list()
  const sita = items.find(item => item.id === 'open-sita-sings-the-blues')

  assert.ok(sita, 'Sita is missing')

  const qualities = sita.sources.map(source => source.quality).sort()

  assert.deepStrictEqual(qualities, ['1080p', '480p', '720p'])

  const streams = await catalog.getStreams(sita)

  assert.strictEqual(streams.length, 3)

  for (const stream of streams) {
    assert.strictEqual(stream.provider, 'open')
    assert.strictEqual(stream.type, 'mp4')
    assert.ok(/archive\.org\/download\/Sita_Sings_the_Blues\//.test(stream.url), stream.url)
    assert.strictEqual(stream.ads, false)
  }
})

test('catalog: streams are normalized and keep license metadata', async () => {
  const items = catalog.list()
  const bbb = items.find(item => item.id === 'open-big-buck-bunny')

  assert.ok(bbb)

  const streams = await catalog.getStreams(bbb)

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].provider, 'open')
  assert.strictEqual(streams[0].quality, '360p')
  assert.strictEqual(streams[0].type, 'mp4')
  assert.strictEqual(streams[0].ads, false)
  assert.strictEqual(streams[0].license, 'CC BY 3.0')
})

test('catalog: short films are a separate type, not mislabelled as features', () => {
  const items = catalog.list()
  const shorts = items.filter(item => item.type === 'short')
  const features = items.filter(item => item.type === 'movie')

  assert.ok(shorts.length >= 5, 'shorts: ' + shorts.length)
  assert.ok(features.length >= 10, 'features: ' + features.length)

  for (const film of features) {
    assert.ok(film.runtime >= 3300, film.title + ' runtime ' + film.runtime)
  }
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

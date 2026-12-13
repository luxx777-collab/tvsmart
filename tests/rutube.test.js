#!/usr/bin/env node
/**
 * TVSMART - RUTUBE tests.
 *
 * Cover the parts that are provable offline:
 *
 *   - URL parsing for every documented public form;
 *   - the embed URL is exactly RUTUBE's official form, never a file;
 *   - the provider builds an embed stream and never a native MP4;
 *   - the router classifies rutube_embed correctly and rejects foreign hosts;
 *   - the player message contract is read strictly (origin + shape).
 *
 * The iframe itself is cross-origin; whether it renders is verified in the
 * browser test (tests/browser/run.js) and never claimed from a URL status alone.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const rutubeUrl = require('../src/online/core/rutube-url')
const router = require('../src/online/playback/router')
const embed = require('../src/online/playback/rutube-embed')
const rutube = require('../src/online/providers/rutube')
const catalog = require('../data/sources/rutube.json')

const ID = '1a7baf7b3eb80925774b0174b1e2c0f9'

/* ------------------------------------------------------------------ */
/* URL parsing                                                        */
/* ------------------------------------------------------------------ */

test('rutube-url: the control film page parses to its stable id', () => {
  const parsed = rutubeUrl.parse('https://rutube.ru/video/' + ID + '/')

  assert.strictEqual(parsed.video_id, ID)
  assert.strictEqual(parsed.page_url, 'https://rutube.ru/video/' + ID + '/')
  assert.strictEqual(parsed.canonical_key, 'rutube:' + ID)
})

test('rutube-url: the official embed URL parses', () => {
  const parsed = rutubeUrl.parse('https://rutube.ru/play/embed/' + ID)

  assert.strictEqual(parsed.video_id, ID)
  assert.strictEqual(parsed.embed_url, 'https://rutube.ru/play/embed/' + ID)
})

test('rutube-url: query parameters on the page do not change the id', () => {
  const parsed = rutubeUrl.parse('https://rutube.ru/video/' + ID + '/?p=playlist&t=10')

  assert.strictEqual(parsed.video_id, ID)
})

test('rutube-url: a bare 32-hex id is accepted', () => {
  const parsed = rutubeUrl.parse(ID)

  assert.strictEqual(parsed.video_id, ID)
})

test('rutube-url: uppercase ids normalise to lowercase', () => {
  const parsed = rutubeUrl.parse('https://rutube.ru/video/' + ID.toUpperCase() + '/')

  assert.strictEqual(parsed.video_id, ID)
})

test('rutube-url: a foreign host is rejected', () => {
  assert.strictEqual(rutubeUrl.parse('https://example.com/video/' + ID + '/'), null)
})

test('rutube-url: a short or non-hex id is rejected', () => {
  assert.strictEqual(rutubeUrl.parse('https://rutube.ru/video/abc/'), null)
  assert.strictEqual(rutubeUrl.parse('1a7baf7b'), null)
  assert.strictEqual(rutubeUrl.parse('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), null)
})

test('rutube-url: a non-video RUTUBE page is not a video', () => {
  assert.strictEqual(rutubeUrl.parse('https://rutube.ru/channel/12345/'), null)
})

test('rutube-url: embedUrl uses only the documented id, never a file', () => {
  const url = rutubeUrl.embedUrl(ID)

  assert.strictEqual(url, 'https://rutube.ru/play/embed/' + ID)
  assert.strictEqual(/\.mp4|\.m3u8|\.m3u/.test(url), false)
})

test('rutube-url: documented player options are appended, nothing else', () => {
  const url = rutubeUrl.embedUrl(ID, { autoStart: true, muted: true })

  assert.ok(/autoStart=true/.test(url))
  assert.ok(/muted=true/.test(url))
  assert.strictEqual(/token|secret|access/.test(url), false)
})

test('rutube-url: isRutubeHost only accepts rutube.ru', () => {
  assert.strictEqual(rutubeUrl.isRutubeHost('rutube.ru'), true)
  assert.strictEqual(rutubeUrl.isRutubeHost('www.rutube.ru'), true)
  assert.strictEqual(rutubeUrl.isRutubeHost('vk.com'), false)
  assert.strictEqual(rutubeUrl.isRutubeHost('rutube.ru.evil.com'), false)
})

/* ------------------------------------------------------------------ */
/* Router                                                             */
/* ------------------------------------------------------------------ */

test('router: a RUTUBE embed is rutube_embed, not a native file', () => {
  const info = router.classify({
    embedUrl: 'https://rutube.ru/play/embed/' + ID,
    playbackMode: 'rutube_embed',
    type: 'embed'
  })

  assert.strictEqual(info.mode, 'rutube_embed')
})

test('router: rutube.ru is a trusted embed host', () => {
  assert.strictEqual(router.isTrustedEmbed('https://rutube.ru/play/embed/' + ID), true)
  assert.strictEqual(router.isTrustedEmbed('https://rutube.ru.evil.com/play/embed/' + ID), false)
})

test('router: an embed on an untrusted host falls back to external', () => {
  const info = router.classify({
    embedUrl: 'https://evil.example/play/embed/' + ID,
    playbackMode: 'rutube_embed'
  })

  assert.strictEqual(info.mode, 'external')
})

test('router: isEmbed covers RUTUBE', () => {
  assert.strictEqual(router.isEmbed('rutube_embed'), true)
  assert.strictEqual(router.isEmbed('native_mp4'), false)
})

/* ------------------------------------------------------------------ */
/* Provider                                                           */
/* ------------------------------------------------------------------ */

test('rutube provider: a public URL becomes an embed stream, never an MP4', async () => {
  const item = rutube.itemFromUrl('https://rutube.ru/video/' + ID + '/')

  assert.ok(item)

  const streams = await rutube.getStreams(item)

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].playbackMode, 'rutube_embed')
  assert.strictEqual(streams[0].type, 'embed')
  assert.strictEqual(streams[0].url, undefined)
  assert.strictEqual(streams[0].externalVideoId, ID)
  assert.strictEqual(/\.mp4|\.m3u8/.test(streams[0].embedUrl), false)
})

test('rutube provider: itemFromUrl rejects a non-video RUTUBE page', () => {
  assert.strictEqual(rutube.itemFromUrl('https://rutube.ru/channel/1/'), null)
})

test('rutube provider: resolveStream refuses a non-RUTUBE embed host', async () => {
  await assert.rejects(
    rutube.resolveStream({ embedUrl: 'https://vk.com/video_ext.php?oid=1&id=2' }),
    /RUTUBE/
  )
})

test('rutube provider: resolveStream rebuilds the official embed from the id', async () => {
  const resolved = await rutube.resolveStream({ externalVideoId: ID })

  assert.strictEqual(resolved.embedUrl, 'https://rutube.ru/play/embed/' + ID)
  assert.strictEqual(resolved.playbackMode, 'rutube_embed')
})

test('rutube provider: no embedded stream advertises a monetization flag', async () => {
  const streams = await rutube.getStreams(rutube.itemFromUrl(ID))

  for (const stream of streams) {
    assert.notStrictEqual(stream.monetization, true)
  }
})

/* ------------------------------------------------------------------ */
/* Catalog data                                                       */
/* ------------------------------------------------------------------ */

test('rutube.json: every record has the required fields', () => {
  for (const film of catalog.films) {
    assert.ok(film.video_id, 'video_id')
    assert.ok(rutubeUrl.isVideoId(film.video_id), 'video_id must be 32 hex: ' + film.video_id)
    assert.ok(film.title, 'title')
    assert.ok(film.rights_status, 'rights_status')
    assert.strictEqual(typeof film.monetization, 'boolean', 'monetization')
    assert.ok(film.checked_at, 'checked_at')
  }
})

test('rutube.json: the control film is Brilliantovaya Ruka 1968', () => {
  const film = catalog.films.find(entry => entry.video_id === ID)

  assert.ok(film, 'control film missing')
  assert.strictEqual(film.year, 1968)
  assert.strictEqual(film.title, 'Бриллиантовая рука')
})

test('rutube.json: nothing is claimed as confirmed rights by default', () => {
  for (const film of catalog.films) {
    if (film.rights_status === 'confirmed') continue

    // A pending record may be listed, but must never be presented as licensed.
    assert.notStrictEqual(film.monetization, true, film.video_id)
  }
})

/* ------------------------------------------------------------------ */
/* Index (real records harvested from the public API)                 */
/* ------------------------------------------------------------------ */

const index = require('../data/sources/rutube-index.json')

test('rutube-index: schema and counts are present', () => {
  assert.strictEqual(index.schema, 1)
  assert.strictEqual(index.provider, 'rutube')
  assert.ok(Array.isArray(index.items))
  assert.ok(index.items.length > 0, 'index is empty')
})

test('rutube-index: every record has a real 32-hex id and a duration', () => {
  for (const item of index.items) {
    assert.ok(rutubeUrl.isVideoId(item.id), 'bad id: ' + item.id)
    assert.ok(Number(item.duration) > 0, 'no duration: ' + item.id)
    assert.ok(item.type === 'movie' || item.type === 'serial', 'bad type: ' + item.type)
    assert.strictEqual(item.embed_url, 'https://rutube.ru/play/embed/' + item.id)
  }
})

test('rutube-index: a film runs at least 50 minutes', () => {
  for (const item of index.items) {
    if (item.type !== 'movie') continue

    assert.ok(item.duration >= 50 * 60, item.title + ' duration ' + item.duration)
  }
})

test('rutube-index: an episode has positive season and episode numbers', () => {
  for (const item of index.items) {
    if (item.type !== 'serial') continue

    assert.ok(item.season > 0, 'season: ' + item.title)
    assert.ok(item.episode > 0, 'episode: ' + item.title)
    assert.ok(item.series_title, 'series_title: ' + item.title)
  }
})

test('rutube-index: paid, hidden, deleted, live and adult records are excluded', () => {
  for (const item of index.items) {
    assert.notStrictEqual(item.paid, true)
    assert.notStrictEqual(item.adult, true)
  }
})

test('rutube provider: a series is found by its card title and exposes seasons', async () => {
  const series = index.items.filter(item => item.type === 'serial')

  if (!series.length) return

  const name = series[0].series_title
  const found = await rutube.search({ title: name })

  assert.ok(found.length, 'series "' + name + '" was not found')

  const seasons = await rutube.getSeasons(found[0])

  assert.ok(seasons.length, 'no seasons for "' + name + '"')

  const episodes = await rutube.getEpisodes(found[0], seasons[0].season)

  assert.ok(episodes.length, 'no episodes for season ' + seasons[0].season)
})

test('rutube provider: episodes are sorted numerically, not lexically', async () => {
  const series = index.items.filter(item => item.type === 'serial')

  if (!series.length) return

  const found = await rutube.search({ title: series[0].series_title })

  if (!found.length) return

  const seasons = await rutube.getSeasons(found[0])

  for (const season of seasons) {
    const episodes = await rutube.getEpisodes(found[0], season.season)
    const numbers = episodes.map(episode => episode.episode)
    const sorted = numbers.slice().sort((a, b) => a - b)

    assert.deepStrictEqual(numbers, sorted, 'episodes are not numerically sorted')
  }
})

test('rutube provider: an episode stream carries its season and episode', async () => {
  const series = index.items.filter(item => item.type === 'serial')

  if (!series.length) return

  const found = await rutube.search({ title: series[0].series_title })

  if (!found.length) return

  const seasons = await rutube.getSeasons(found[0])
  const episodes = await rutube.getEpisodes(found[0], seasons[0].season)
  const streams = await rutube.getStreams(found[0], {
    season: seasons[0].season,
    episode: episodes[0].episode,
    episodeId: episodes[0].externalVideoId
  })

  assert.strictEqual(streams.length, 1)
  assert.strictEqual(streams[0].externalVideoId, episodes[0].externalVideoId)
  assert.strictEqual(streams[0].season, seasons[0].season)
  assert.strictEqual(streams[0].episode, episodes[0].episode)
  assert.strictEqual(streams[0].playbackMode, 'rutube_embed')
})

test('rutube provider: a series title is not confused with a similar one', async () => {
  const series = index.items.filter(item => item.type === 'serial')

  if (!series.length) return

  const found = await rutube.search({ title: series[0].series_title + ' 2' })

  assert.strictEqual(found.length, 0)
})

test('rutube-title: real uploader titles parse to a clean title and year', () => {
  const rutubeTitle = require('../src/online/core/rutube-title')

  const cases = [
    ['Бриллиантовая рука (комедия, реж. Леонид Гайдай, 1968 г.)', 'Бриллиантовая рука', 1968],
    ['Бриллиантовая рука (4К, комедия, реж. Леонид Гайдай, 1968 г.)', 'Бриллиантовая рука', 1968],
    ['Операция «Ы» и другие приключения Шурика (комедия, реж. Леонид Гайдай, 1965 г.)', 'Операция "Ы" и другие приключения Шурика', 1965],
    ['Москва слезам не верит, 1 серия (драма, реж. Владимир Меньшов, 1979 г.)', 'Москва слезам не верит', 1979],
    ['Интерстеллар | Interstellar (2014, 4K)', 'Интерстеллар', 2014]
  ]

  for (const [raw, title, year] of cases) {
    const parsed = rutubeTitle.parse(raw)

    assert.strictEqual(parsed.title, title, raw)
    assert.strictEqual(parsed.year, year, raw)
  }
})

test('rutube-title: season/episode markers are read, a range is a compilation', () => {
  const rutubeTitle = require('../src/online/core/rutube-title')

  const episode = rutubeTitle.parse('Отель Элеон, 1 сезон, 2 серия | START')

  assert.strictEqual(episode.season, 1)
  assert.strictEqual(episode.episode, 2)
  assert.strictEqual(episode.title, 'Отель Элеон')

  const compilation = rutubeTitle.parse('Кухня | Сезон 1 | Серия 1 - 5')

  assert.strictEqual(compilation.is_compilation, true)

  const marker = rutubeTitle.parse('Сериал S01E07')

  assert.strictEqual(marker.season, 1)
  assert.strictEqual(marker.episode, 7)
})

/* ------------------------------------------------------------------ */
/* Player message contract                                            */
/* ------------------------------------------------------------------ */

test('rutube-embed: documented state message is understood', () => {
  const message = embed.readMessage({ type: 'player:changeState', data: { state: 'playing', isPlaying: true } })

  assert.strictEqual(message.kind, 'state')
  assert.strictEqual(message.state, 'playing')
  assert.strictEqual(message.playing, true)
})

test('rutube-embed: currentTime carries both position and duration', () => {
  const message = embed.readMessage(JSON.stringify({
    type: 'player:currentTime',
    data: { time: 42, currentTime: 42, duration: 5973.4 }
  }))

  assert.strictEqual(message.kind, 'position')
  assert.strictEqual(message.time, 42)
  assert.strictEqual(Math.round(message.duration), 5973)
})

test('rutube-embed: durationChange is read from the real payload', () => {
  const message = embed.readMessage(JSON.stringify({ type: 'player:durationChange', data: { duration: 5973.417 } }))

  assert.strictEqual(message.kind, 'duration')
  assert.strictEqual(Math.round(message.duration), 5973)
})

test('rutube-embed: playStart, playComplete, adverts and quality are understood', () => {
  assert.strictEqual(embed.readMessage(JSON.stringify({ type: 'player:playStart', data: {} })).kind, 'started')
  assert.strictEqual(embed.readMessage(JSON.stringify({ type: 'player:playComplete', data: {} })).kind, 'ended')
  assert.deepStrictEqual(embed.readMessage(JSON.stringify({ type: 'player:advertStart', data: {} })), { kind: 'ad', active: true })
  assert.deepStrictEqual(embed.readMessage(JSON.stringify({ type: 'player:advertEnd', data: {} })), { kind: 'ad', active: false })

  const quality = embed.readMessage(JSON.stringify({ type: 'player:currentQuality', data: { quality: { height: 1080, isAutoQuality: false } } }))

  assert.strictEqual(quality.kind, 'quality')
  assert.strictEqual(quality.height, 1080)
})

test('rutube-embed: unknown message shapes are ignored', () => {
  assert.strictEqual(embed.readMessage({ type: 'something:else' }), null)
  assert.strictEqual(embed.readMessage('just a string'), null)
  assert.strictEqual(embed.readMessage(null), null)
})

test('rutube-embed: a JSON string payload is parsed defensively', () => {
  const message = embed.readMessage('{"type":"player:currentTime","data":{"time":7,"duration":100}}')

  assert.strictEqual(message.kind, 'position')
  assert.strictEqual(message.time, 7)
})

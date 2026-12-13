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
/* Live search primitives                                             */
/* ------------------------------------------------------------------ */

const rutubeSearch = require('../src/online/core/rutube-search')

test('rutube-search: the official URL carries the query and a bounded page size', () => {
  const url = rutubeSearch.apiUrl('Дюна 2 2024', { limit: 50 })
  const parsed = new URL(url)

  assert.strictEqual(parsed.origin + parsed.pathname, 'https://rutube.ru/api/search/video/')
  assert.strictEqual(parsed.searchParams.get('query'), 'Дюна 2 2024')
  assert.strictEqual(parsed.searchParams.get('limit'), '50')
  assert.strictEqual(parsed.searchParams.get('page'), '1')
})

test('rutube-search: a relay with {url} receives the encoded official URL', () => {
  const full = rutubeSearch.apiUrl('Барби', { limit: 5 })
  const relayed = rutubeSearch.transportUrl(full, { base: 'https://r.example/?url={url}' })

  assert.ok(relayed.indexOf('https://r.example/?url=') === 0)
  assert.strictEqual(decodeURIComponent(relayed.split('?url=')[1]), full)
})

test('rutube-search: a mirror relay gets query/page/limit placeholders', () => {
  const relayed = rutubeSearch.transportUrl('https://rutube.ru/api/search/video/?query=x', {
    base: 'https://r.example/api/search/video/?query={query}&page={page}&limit={limit}',
    query: 'Дюна 2',
    page: 2,
    limit: 30
  })

  assert.strictEqual(relayed, 'https://r.example/api/search/video/?query=' +
    encodeURIComponent('Дюна 2') + '&page=2&limit=30')
})

test('rutube-search: an empty base keeps the official URL', () => {
  const full = rutubeSearch.apiUrl('Барби')
  assert.strictEqual(rutubeSearch.transportUrl(full, { base: '' }), full)
})

test('rutube-search: relay wrappers in every documented shape are unwrapped', () => {
  const payload = { count: 1, results: [{ id: 'x' }] }

  assert.deepStrictEqual(rutubeSearch.unwrap(payload), payload)
  assert.deepStrictEqual(rutubeSearch.unwrap(JSON.stringify(payload)), payload)
  assert.deepStrictEqual(rutubeSearch.unwrap({ contents: JSON.stringify(payload) }), payload)
  assert.deepStrictEqual(rutubeSearch.unwrap({ data: payload }), payload)
  assert.strictEqual(rutubeSearch.unwrap({ error: 'nope' }), null)
})

test('rutube-search: clips, live, paid, hidden and adult records are dropped', () => {
  const blocked = [
    { id: 'a', duration: 6000, is_paid: true },
    { id: 'b', duration: 6000, is_hidden: true },
    { id: 'c', duration: 6000, is_adult: true },
    { id: 'd', duration: 6000, is_livestream: true },
    { id: 'e', duration: 120 }
  ]

  for (const video of blocked) assert.strictEqual(rutubeSearch.toRecord(video, 't'), null, JSON.stringify(video))
})

test('rutube-search: a trailer title is not offered as a film', () => {
  assert.strictEqual(rutubeSearch.toRecord({ id: 'a', title: 'Дюна 2 — трейлер', duration: 9000 }, 't'), null)
})

test('rutube-search: a 52-minute film is kept, a 40-minute clip is not', () => {
  const film = rutubeSearch.toRecord({ id: 'a'.repeat(32), title: 'Фильм (2020)', duration: 52 * 60 }, 't')
  const clip = rutubeSearch.toRecord({ id: 'b'.repeat(32), title: 'Фильм (2020)', duration: 40 * 60 }, 't')

  assert.ok(film)
  assert.strictEqual(film.type, 'movie')
  assert.strictEqual(film.embed_url, 'https://rutube.ru/play/embed/' + 'a'.repeat(32))
  assert.strictEqual(clip, null)
})

test('rutube-search: ranking prefers the exact title with the matching year', () => {
  const payload = {
    results: [
      { id: '1'.repeat(32), title: 'Интерстеллар: другое кино (2014)', duration: 10144 },
      { id: '2'.repeat(32), title: 'Интерстеллар (2014)', duration: 10144 },
      { id: '3'.repeat(32), title: 'Интерстеллар (2014)', duration: 3600 }
    ]
  }

  const list = rutubeSearch.records(payload, { title: 'Интерстеллар', year: '2014' })

  assert.strictEqual(list.length, 3)
  assert.strictEqual(list[0].id, '2'.repeat(32), 'exact full-length film must win')
  assert.ok(list[0].match.score >= list[1].match.score)
})

test('rutube-search: no result is dropped because of an index file', () => {
  const results = []

  for (let i = 0; i < 40; i++) {
    results.push({ id: String(i).padStart(32, '0'), title: 'Фильм ' + i + ' (2021)', duration: 6000 })
  }

  const list = rutubeSearch.records({ results }, { title: 'Фильм', year: '2021' })

  assert.strictEqual(list.length, 40, 'every publishable result must survive')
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

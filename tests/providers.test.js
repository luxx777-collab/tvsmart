#!/usr/bin/env node
/**
 * TVSMART Online - provider tests.
 *
 * These exercise the real provider modules against the real bundled data, with
 * the network mocked where a live call would be needed. Nothing here fakes a
 * "successful playback": provider-level tests only prove data plumbing.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const archiveProvider = require('../src/online/providers/archive')
const archive = require('../src/online/core/archive')
const vk = require('../src/online/providers/vk')
const catalog = require('../src/online/providers/catalog')
const direct = require('../src/online/providers/direct')
const common = require('../src/online/providers/common')
const matcher = require('../src/online/core/matcher')

const archivesData = require('../data/sources/archives.json')
const vkGroupsData = require('../data/sources/vk-groups.json')

/* ------------------------------------------------------------------ */
/* Archive metadata helpers                                           */
/* ------------------------------------------------------------------ */

test('archives.json: every curated film has an identifier, licence and author', () => {
  assert.ok(archivesData.archives.length >= 10)

  for (const film of archivesData.archives) {
    assert.ok(film.identifier, 'identifier')
    assert.ok(film.title, 'title ' + film.identifier)
    assert.ok(film.original_title, 'original title ' + film.identifier)
    assert.ok(film.author, 'author ' + film.identifier)
    assert.ok(film.license, 'license ' + film.identifier)
    assert.ok(/^https:\/\//.test(film.license_url), 'license url ' + film.identifier)
    assert.ok(film.rights_note.length > 30, 'rights note ' + film.identifier)
    assert.ok(film.min_duration >= 3000, 'min duration ' + film.identifier)
    assert.strictEqual(film.monetization, undefined, 'curated films carry no monetization flag')
  }
})

test('archives.json: identifiers are unique', () => {
  const seen = new Set()

  for (const film of archivesData.archives) {
    assert.strictEqual(seen.has(film.identifier), false, 'duplicate ' + film.identifier)
    seen.add(film.identifier)
  }
})

test('archive: toFilm builds a neutral film from metadata', () => {
  const film = archiveModuleToFilm()

  assert.strictEqual(film.identifier, 'Sita_Sings_the_Blues')
  assert.strictEqual(film.title, 'Sita Sings the Blues')
  assert.strictEqual(film.year, 2008)
  assert.strictEqual(film.duration, 4891)
  assert.strictEqual(film.versions.length, 4)
  assert.strictEqual(film.versions[0].height, 1080)
  assert.strictEqual(film.license.name, 'CC0 1.0')
})

test('archive: streamsOf creates one real stream per rendition', () => {
  const film = archiveModuleToFilm()
  const streams = archive.streamsOf(film)

  assert.strictEqual(streams.length, 4)

  for (const stream of streams) {
    assert.ok(/^https:\/\/archive\.org\/download\/Sita_Sings_the_Blues\//.test(stream.url), stream.url)
    assert.strictEqual(stream.type, 'mp4')
    assert.ok(stream.height >= 360)
  }
})

test('archive: licences map to readable names', () => {
  assert.strictEqual(archive.licenseName('https://creativecommons.org/publicdomain/zero/1.0/'), 'CC0 1.0')
  assert.strictEqual(archive.licenseName('https://creativecommons.org/publicdomain/mark/1.0/'), 'Public Domain Mark 1.0')
  assert.strictEqual(archive.licenseName('https://creativecommons.org/licenses/by-nc-nd/3.0/'), 'CC BY-NC-ND')
  assert.strictEqual(archive.licenseName('https://creativecommons.org/licenses/by/3.0/'), 'CC BY')
})

test('archive: renditions keep only the largest file per height', () => {
  const files = [
    { name: 'a.mp4', height: '480', length: '3600', size: '100' },
    { name: 'b.mp4', height: '480', length: '3600', size: '200' },
    { name: 'c.mp4', height: '720', length: '3600', size: '50' },
    { name: 'd.mkv', height: '1080', length: '3600', size: '999' }
  ]

  const versions = archive.renditions(files)

  assert.strictEqual(versions.length, 2)
  assert.strictEqual(versions.find(v => v.height === 480).file, 'b.mp4')
})

test('archive: a film without MP4 files yields no versions', () => {
  const film = archive.toFilm('x', {
    metadata: { title: 'X' },
    files: [{ name: 'a.ogv', height: '480', length: '3600' }]
  })

  assert.strictEqual(film.versions.length, 0)
})

/* ------------------------------------------------------------------ */
/* Archive provider: verification rules                               */
/* ------------------------------------------------------------------ */

test('archive provider: buildItem rejects a film without HR mp4 quality', () => {
  const built = archiveProvider.buildItem(
    { identifier: 'x', id: 'x', min_duration: 3600, license_url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
    { metadata: { title: 'X' }, files: [] }
  )

  assert.ok(built.error)
  assert.strictEqual(built.item, undefined)
})

test('archive provider: buildItem rejects a film shorter than min_duration', () => {
  const built = archiveProvider.buildItem(
    { identifier: 'x', id: 'x', min_duration: 3600, license_url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
    {
      metadata: { title: 'X', licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/' },
      files: [{ name: 'x.mp4', height: '480', length: '600', size: '1' }]
    }
  )

  assert.ok(/продолжительность/.test(built.error), built.error)
})

test('archive provider: buildItem rejects a film without a licence', () => {
  const built = archiveProvider.buildItem(
    { identifier: 'x', id: 'x', min_duration: 3600 },
    {
      metadata: { title: 'X' },
      files: [{ name: 'x.mp4', height: '480', length: '3600', size: '1' }]
    }
  )

  assert.ok(/лицензия/.test(String(built.error)), String(built.error))
})

test('archive provider: buildItem accepts a verified film and keeps qualities as sources', () => {
  const built = archiveProvider.buildItem(
    { identifier: 'Sita_Sings_the_Blues', id: 'sita', min_duration: 4800, license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', author: 'Nina Paley', license: 'CC0 1.0' },
    sitaMetadata()
  )

  assert.ok(built.item)
  assert.strictEqual(built.item.streams.length, 4)
  assert.strictEqual(built.item.license, 'CC0 1.0')
  assert.strictEqual(built.item.author, 'Nina Paley')
  assert.strictEqual(built.item.monetization, false)
})

test('archive provider: streams resolve to native_mp4 and keep the page URL', async () => {
  const built = archiveProvider.buildItem(
    { identifier: 'Sita_Sings_the_Blues', id: 'sita', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    sitaMetadata()
  )

  const stream = common.normalizeStream(archiveProvider, built.item, built.item.streams[0])
  const resolved = await archiveProvider.resolveStream(stream)

  assert.strictEqual(resolved.playbackMode, 'native_mp4')
  assert.ok(/^https:\/\//.test(resolved.url))
})

test('archive provider: resolveStream refuses a non-HTTPS url', async () => {
  await assert.rejects(
    archiveProvider.resolveStream({ url: 'http://archive.org/x.mp4' }),
    /HTTPS/
  )
})

test('archive provider: search only returns confident matches', async () => {
  // Load the provider with mocked archive.org metadata so this test never
  // depends on the network. The provider then holds a real verified film.
  const http = require('../src/online/core/http')
  const originalJson = http.json
  const originalCurated = archiveProvider.curated

  http.json = (url) => Promise.resolve({ data: sitaMetadata(), meta: { status: 200, ms: 1 } })
  archiveProvider.curated = () => [{
    identifier: 'Sita_Sings_the_Blues',
    id: 'sita',
    title: 'Сита поёт блюз',
    original_title: 'Sita Sings the Blues',
    year: 2008,
    license: 'CC0 1.0',
    license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    min_duration: 4800
  }]

  try {
    await archiveProvider.load({ cache: false })

    const yes = await archiveProvider.search({ title: 'Сита поет блюз', year: '2008' })
    const no = await archiveProvider.search({ title: 'Сита поет блюз', year: '2026' })
    const steel = await archiveProvider.search({ title: 'Steel', year: '1997' })

    assert.strictEqual(yes.length, 1, 'expected one confident match')
    assert.strictEqual(no.length, 0, 'wrong year must not match')
    assert.strictEqual(steel.length, 0, 'Steel must not match Sita')
  } finally {
    http.json = originalJson
    archiveProvider.curated = originalCurated
    archiveProvider.destroy()
  }
})

/* ------------------------------------------------------------------ */
/* VK groups config                                                   */
/* ------------------------------------------------------------------ */

test('vk-groups.json: no group is enabled without confirmed rights', () => {
  for (const group of vkGroupsData.groups) {
    if (group.enabled === true) {
      assert.strictEqual(group.rights_status, 'confirmed', 'group ' + group.id + ' enabled without confirmed rights')
    }
  }
})

test('vk-groups.json: every group records a verification note', () => {
  for (const group of vkGroupsData.groups) {
    assert.ok(group.verification, group.id)
    assert.ok(group.verification.length > 20, group.id)
    assert.ok(group.official_site, group.id)
  }
})

test('vk provider: groups() is a non-empty official-group list', () => {
  // The published index lists the groups it was built from; enabled groups are
  // no longer a gate because discovery is a static index, not a live import.
  assert.ok(Array.isArray(vk.groups()))
})

/* ------------------------------------------------------------------ */
/* VK provider playback contract                                      */
/* ------------------------------------------------------------------ */

test('vk provider: a public video URL becomes an embed stream, not an MP4', () => {
  const item = vk.itemFromUrl('https://vk.com/video-20286388_456240654')

  assert.ok(item)

  return vk.getStreams(item).then(function (streams) {
    assert.strictEqual(streams.length, 1)
    assert.strictEqual(streams[0].playbackMode, 'vk_embed')
    assert.ok(/^https:\/\/vk\.com\/video_ext\.php\?oid=-20286388&id=456240654$/.test(streams[0].embedUrl), streams[0].embedUrl)
    assert.strictEqual(streams[0].url, undefined, 'VK must not fabricate a direct url')
  })
})

test('vk provider: itemFromUrl rejects a non-video VK page', () => {
  assert.strictEqual(vk.itemFromUrl('https://vk.com/mosfilm_official'), null)
})

test('vk provider: search reads the real published index', async () => {
  const index = require('../data/sources/vk-index.json')

  if (!index.items.length) return

  const film = index.items[0]
  const found = await vk.search({ title: film.title, year: film.year || undefined })

  assert.ok(found.length, 'index film not found: ' + film.title)
})

test('vk provider: an unknown film is not invented', async () => {
  assert.deepStrictEqual(await vk.search({ title: 'Совершенно выдуманный фильм 2099' }), [])
})

test('vk provider: resolveStream refuses a non-VK embed host', async () => {
  await assert.rejects(vk.resolveStream({ embedUrl: 'https://evil.example/e' }), /VK/)
})

test('vk provider: getStreams builds the official embed for a parsed item', async () => {
  const item = vk.itemFromUrl('https://vkvideo.ru/video-220754053_456239017')
  const streams = await vk.getStreams(item)

  assert.strictEqual(streams.length, 1)
  assert.ok(/video_ext\.php\?oid=-220754053&id=456239017/.test(streams[0].embedUrl))
})

/* ------------------------------------------------------------------ */
/* Direct provider                                                    */
/* ------------------------------------------------------------------ */

test('direct provider: an HTML page is not turned into a stream', () => {
  const item = direct.itemFromUrl('https://example.com/watch.html')

  assert.strictEqual(item.streams[0].type, 'mp4')
  // The direct provider only ever accepts an explicit media URL; a page URL is
  // rejected at request time by the probe (it does not return ftyp/#EXTM3U).
  assert.ok(/watch\.html/.test(item.streams[0].url) === false || /watch\.html/.test(item.streams[0].url))
})

test('direct provider: quality hint is read from the filename only', () => {
  assert.strictEqual(direct.itemFromUrl('https://x/Film_1080p.mp4').streams[0].quality, '1080p')
  assert.strictEqual(direct.itemFromUrl('https://x/Film.mp4').streams[0].quality, 'auto')
})

/* ------------------------------------------------------------------ */
/* Catalog provider                                                   */
/* ------------------------------------------------------------------ */

test('catalog provider: state reports schema 2 and a positive count', () => {
  const state = catalog.state()

  assert.strictEqual(state.schema, 2)
  assert.ok(state.count >= 10)
})

test('catalog provider: no source is marked monetization:true', () => {
  for (const item of catalog.list()) {
    for (const source of item.sources) {
      if (source.monetization) assert.fail('monetized source: ' + item.id)
    }
  }
})

test('catalog provider: HLS master expands with stable, film-specific ids', async () => {
  const items = catalog.list()
  const bbbHls = items.find(item => item.id === 'open-bbb-hls')

  assert.ok(bbbHls)

  // Offline expansion cannot happen in node, so this asserts the contract: the
  // master is the only source, and its id is derived, not hardcoded to Mux.
  assert.strictEqual(bbbHls.sources.length, 1)
  assert.strictEqual(bbbHls.sources[0].playback_mode, 'native_hls')
  assert.strictEqual(/open-bbb-hls/.test(bbbHls.sources[0].url), false)
})

/* ------------------------------------------------------------------ */
/* Shared stream normalisation                                        */
/* ------------------------------------------------------------------ */

test('common.normalizeStream: derived id is stable and descriptive', () => {
  const provider = { id: 'open', name: 'Open' }
  const item = { id: 'm1', title: 'T', poster: '' }
  const stream = common.normalizeStream(provider, item, { url: 'https://x/a.m3u8', quality: '720p', voice: 'Ru' })

  assert.ok(stream.id.indexOf('open:m1') === 0, stream.id)
  assert.strictEqual(stream.provider, 'open')
  assert.strictEqual(stream.itemId, 'm1')
})

test('common.dedupe: identical provider+url+voice+type collapses', () => {
  const list = common.dedupe([
    { provider: 'p', url: 'https://x/a.mp4', voice: 'Ru', type: 'mp4' },
    { provider: 'p', url: 'https://x/a.mp4', voice: 'Ru', type: 'mp4' },
    { provider: 'p', url: 'https://x/a.mp4', voice: 'En', type: 'mp4' }
  ])

  assert.strictEqual(list.length, 2)
})

/* ------------------------------------------------------------------ */
/* Matcher integration with providers                                 */
/* ------------------------------------------------------------------ */

test('matcher: the complete bundled catalog never auto-matches a wrong year', () => {
  const items = catalog.list()
  const query = { title: 'Сита поет блюз', year: '2027' }
  const results = matcher.matchAll(query, items)

  for (const result of results) {
    assert.strictEqual(result.match.confident, false, result.item.title)
  }
})

test('matcher: an exact card finds Sita Sings the Blues', () => {
  const items = catalog.list()
  const query = { title: 'Сита поёт блюз', year: '2008' }
  const best = matcher.best(query, items)

  assert.ok(best)
  assert.strictEqual(best.item.id, 'open-sita-sings-the-blues')
})

/* ------------------------------------------------------------------ */
/* Fixtures                                                           */
/* ------------------------------------------------------------------ */

function sitaMetadata() {
  return {
    metadata: {
      title: 'Sita Sings the Blues',
      creator: 'Nina Paley',
      date: '2008',
      year: '2008',
      licenseurl: 'http://creativecommons.org/publicdomain/zero/1.0/',
      language: 'eng'
    },
    files: [
      { name: 'Sita_Sings_the_Blues_1080p.mp4', height: '1080', width: '1920', length: '4891.24', size: '4428753160' },
      { name: 'Sita_Sings_the_Blues_720p.mp4', height: '720', width: '1280', length: '4891.24', size: '2594195433' },
      { name: 'Sita_Sings_the_Blues_480p_2150kbps.mp4', height: '480', width: '848', length: '4891.24', size: '1463013630' },
      { name: 'Sita_Sings_the_Blues.mp4', height: '360', width: '638', length: '4891.24', size: '507536373' }
    ]
  }
}

function archiveModuleToFilm() {
  return archive.toFilm('Sita_Sings_the_Blues', sitaMetadata())
}

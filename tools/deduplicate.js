#!/usr/bin/env node
/**
 * TVSMART - catalog deduplication.
 *
 * Runs the same identity rules the plugin uses at runtime, but over the whole
 * published catalog, so an importer cannot slowly fill it with the same film
 * three times.
 *
 * Rules:
 *   - a film is identified by its external id when present, otherwise by
 *     normalised title + year + type (never title alone);
 *   - a source inside a film is identified by provider + external video id +
 *     edition + season + episode + voice + quality, and by the URL only when
 *     the provider gave one;
 *   - two different videos of the same provider with the same voice and no URL
 *     are kept apart, because they are different videos.
 *
 * Usage:
 *   node tools/deduplicate.js            # rewrite the catalog
 *   node tools/deduplicate.js --dry-run  # report only
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'deduplicate.json')

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const util = require(path.join(ROOT, 'src', 'online', 'core', 'util.js'))

const DRY = process.argv.indexOf('--dry-run') > -1

function filmKey(item) {
  const external = item.external_id || item.archive_id || item.identifier

  if (external) return 'ext:' + String(external)

  if (item.imdb_id) return 'imdb:' + String(item.imdb_id).toLowerCase()
  if (item.tmdb_id) return 'tmdb:' + String(item.tmdb_id)

  return [
    'title',
    util.normalizeTitle(item.original_title || item.title),
    Number(item.year) || 0,
    item.type || 'movie'
  ].join(':')
}

function sourceKey(source, item) {
  const provider = source.provider || 'unknown'
  const video = source.external_video_id || source.external_id || source.video_id || ''
  const edition = source.edition_id || 'original'
  const season = Number(source.season) || 0
  const episode = Number(source.episode) || 0
  const voiceId = require(path.join(ROOT, 'src', 'online', 'core', 'stream-id.js'))

  const voice = voiceId.voiceKey({
    voice: source.voice,
    voiceId: source.voice_id,
    audioTrack: source.audio_track
  })

  const quality = source.quality || ''

  if (source.url) return ['url', provider, source.url, voice].join('|')
  if (source.embed_url && !video) return ['embed', provider, source.embed_url, voice].join('|')

  // No URL: identity must come from the provider's own coordinates, otherwise
  // two RUTUBE or VK records without a temporary URL collapse into one.
  return ['coords', provider, item.id || '', video || source.id || '', edition, season, episode, voice, quality].join('|')
}

/** Prefer the entry that carries more verified information. */
function better(a, b) {
  const score = value => {
    let result = 0
    if (value.url) result += 8
    if (value.verified) result += 4
    if (value.embed_url) result += 2
    if (value.quality) result += 1
    return result
  }

  return score(b) > score(a) ? b : a
}

function main() {
  const data = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
  const parsed = schema.parse(data)

  const report = {
    at: new Date().toISOString(),
    before: parsed.items.length,
    after: 0,
    removedItems: [],
    removedSources: 0,
    dryRun: DRY
  }

  const byFilm = new Map()

  for (const item of parsed.items) {
    const key = filmKey(item)
    const existing = byFilm.get(key)

    if (!existing) {
      byFilm.set(key, Object.assign({}, item, { sources: (item.sources || []).slice() }))
      continue
    }

    report.removedItems.push(item.id)

    // Keep one film record but merge its sources: two importers may each know a
    // different verified quality of the same film.
    existing.sources = (existing.sources || []).concat(item.sources || [])
  }

  for (const item of byFilm.values()) {
    const seen = new Map()
    const list = []

    for (const source of item.sources || []) {
      const key = sourceKey(source, item)
      const existing = seen.get(key)

      if (!existing) {
        seen.set(key, list.length)
        list.push(source)
        continue
      }

      report.removedSources++

      const winner = better(list[existing], source)

      list[existing] = winner
    }

    item.sources = list
  }

  const items = Array.from(byFilm.values())

  report.after = items.length

  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log('фильмов: ' + report.before + ' → ' + report.after +
    ', удалено источников-дубликатов: ' + report.removedSources)

  if (DRY) {
    console.log('dry run: каталог не изменён')
    return
  }

  if (report.after === 0) {
    console.error('Пустой результат: каталог не перезаписан')
    process.exit(1)
  }

  const document = schema.serialize(items, {
    title: data.title,
    license_note: data.license_note
  })

  const tmp = CATALOG + '.tmp'

  fs.writeFileSync(tmp, JSON.stringify(document, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, CATALOG)

  console.log('каталог перезаписан атомарно')
}

try {
  main()
} catch (error) {
  console.error(error)
  process.exit(1)
}

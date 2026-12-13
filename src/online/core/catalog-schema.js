/**
 * TVSMART Online - catalog v2 (with v1 migration and item-level validation).
 *
 * v1 was a flat {schema:1, items:[{streams:[...]}]} file. v2 separates a film
 * from its sources so one film can have several qualities, providers and
 * playback modes without turning into several cards.
 *
 *   {
 *     schema: 2,
 *     items: [{
 *       id, title, original_title, year, type, runtime,
 *       imdb_id, tmdb_id, kinopoisk_id, genres, sources: [{
 *         id, provider, external_id, playback_mode, page_url, quality,
 *         language, verified, checked_at, monetization, url, embed_url, height
 *       }]
 *     }]
 *   }
 *
 * Validation never rejects the whole catalog for one bad entry: invalid items
 * are dropped and reported, valid ones stay. A v1 file is migrated in place on
 * read, so old catalogs keep working.
 */
'use strict'

var util = require('./util')

var SCHEMA = 2

var MODES = ['native_mp4', 'native_hls', 'native_dash', 'vk_embed', 'partner_embed', 'external']

var LIMITS = {
  title: 300,
  text: 4000,
  sources: 80
}

function text(value, max) {
  return String(value === null || typeof value === 'undefined' ? '' : value)
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
    .slice(0, max || LIMITS.text)
}

function yearOf(value) {
  var match = String(value || '').match(/(1[89][0-9]{2}|20[0-9]{2}|21[0-9]{2})/)

  return match ? parseInt(match[1], 10) : 0
}

function idOf(value, fallback) {
  var textValue = text(value, 120).toLowerCase()

  if (textValue) return textValue.replace(/[^a-z0-9._-]+/g, '-')

  return fallback || ''
}

function isHttps(value) {
  return /^https:\/\//i.test(String(value || ''))
}

function modeOf(source) {
  var mode = text(source && (source.playback_mode || source.playbackMode || source.mode), 40).toLowerCase()

  if (MODES.indexOf(mode) > -1) return mode

  var url = String(source && (source.url || '') || '')
  var embed = String(source && (source.embed_url || source.embedUrl || '') || '')

  if (embed) return /vk(video)?\.(com|ru)/i.test(embed) ? 'vk_embed' : 'partner_embed'

  var ext = util.extensionOf(url)

  if (ext === 'm3u8') return 'native_hls'
  if (ext === 'mpd') return 'native_dash'
  if (ext === 'mp4' || ext === 'm4v' || ext === 'webm') return 'native_mp4'

  return 'external'
}

function normalizeSource(raw, itemId, index) {
  var source = raw || {}
  var url = text(source.url, 2000)
  var embed = text(source.embed_url || source.embedUrl, 2000)
  var page = text(source.page_url || source.pageUrl || source.source_url, 2000)

  var mode = modeOf({ playback_mode: source.playback_mode, url: url, embed_url: embed })

  if (mode === 'external' && !page && !url) return null
  if (mode !== 'external' && !url && !embed) return null
  if (url && !isHttps(url)) return null
  if (embed && !isHttps(embed)) return null

  return {
    id: idOf(source.id, itemId + '-s' + (index + 1)),
    provider: text(source.provider, 60) || 'archive',
    external_id: text(source.external_id, 200),
    playback_mode: mode,
    page_url: page,
    url: url,
    embed_url: embed,
    quality: text(source.quality, 20),
    height: parseInt(source.height, 10) || util.qualityRank(source.quality),
    language: text(source.language, 12) || 'ru',
    voice: text(source.voice, 80) || '',
    verified: source.verified === true,
    checked_at: text(source.checked_at, 40),
    monetization: source.monetization === true,
    rights_status: text(source.rights_status, 40) || 'pending',
    license: text(source.license, 120),
    license_url: text(source.license_url || source.licenseUrl, 500),
    author: text(source.author, 300),
    note: text(source.note, 500),
    file: text(source.file, 500),
    duration: parseInt(source.duration, 10) || 0
  }
}

/**
 * Normalize one item, validating and dropping the invalid bits.
 * @returns {object|null}
 */
function normalizeItem(raw, index) {
  if (!raw || typeof raw !== 'object') return null

  var title = text(raw.title, LIMITS.title)

  if (!title) return null

  var id = idOf(raw.id, 'item-' + (index + 1))

  if (!id) return null

  var type = text(raw.type, 20)

  var item = {
    id: id,
    title: title,
    original_title: text(raw.original_title, LIMITS.title),
    year: yearOf(raw.year),
    type: type === 'serial' ? 'serial' : (type === 'short' ? 'short' : 'movie'),
    runtime: parseInt(raw.runtime, 10) || 0,
    imdb_id: text(raw.imdb_id, 40),
    tmdb_id: text(raw.tmdb_id, 40),
    kinopoisk_id: text(raw.kinopoisk_id, 40),
    genres: util.isArray(raw.genres) ? raw.genres.map(function (g) { return text(g, 60) }).filter(Boolean) : [],
    description: text(raw.description, LIMITS.text),
    poster: isHttps(raw.poster) ? text(raw.poster, 1000) : '',
    sources: []
  }

  var rawSources = []

  if (util.isArray(raw.sources)) rawSources = raw.sources
  else if (util.isArray(raw.streams)) rawSources = raw.streams

  for (var i = 0; i < rawSources.length && i < LIMITS.sources; i++) {
    var source = normalizeSource(rawSources[i], id, i)

    if (source) item.sources.push(source)
  }

  if (!item.sources.length) return null

  // Older v1 fields were stored once per item: lift them onto sources.
  if (raw.license || raw.license_url || raw.author) {
    for (var s = 0; s < item.sources.length; s++) {
      if (!item.sources[s].license) item.sources[s].license = text(raw.license, 120)
      if (!item.sources[s].license_url) item.sources[s].license_url = text(raw.license_url || raw.licenseUrl, 500)
      if (!item.sources[s].author) item.sources[s].author = text(raw.author, 300)
    }
  }

  if (!item.description && raw.description) item.description = text(raw.description, LIMITS.text)

  return item
}

/**
 * Migrate a v1 item: flat `streams` become `sources`, hls flag is honoured.
 */
function migrateV1Item(raw, index) {
  var streams = util.isArray(raw.streams) ? raw.streams : []
  var sources = []

  for (var i = 0; i < streams.length; i++) {
    var stream = util.assign({}, streams[i])

    stream.provider = raw.provider || stream.provider || 'archive'
    stream.playback_mode = stream.type === 'hls' ? 'native_hls' : (stream.type === 'dash' ? 'native_dash' : 'native_mp4')
    stream.page_url = raw.source_url || raw.sourceUrl || ''
    stream.license = raw.license || stream.license || ''
    stream.license_url = raw.license_url || ''
    stream.author = raw.author || ''

    // A v1 HLS item bundled a Mux master; the actual renditions are resolved
    // at runtime, not stored as separate items.
    if (raw.hls === true && stream.type === 'hls') stream.playback_mode = 'native_hls'

    sources.push(stream)
  }

  return normalizeItem(util.assign({}, raw, { sources: sources, streams: [] }), index)
}

/**
 * Parse and validate an arbitrary catalog document.
 *
 * @param {object} data
 * @returns {{ok, schema, items, errors, warnings, migrated}}
 */
function parse(data) {
  var errors = []
  var warnings = []
  var items = []

  if (!data || typeof data !== 'object') {
    return { ok: false, schema: 0, items: [], errors: ['каталог не является объектом'], warnings: warnings, migrated: false }
  }

  if (!util.isArray(data.items)) {
    return { ok: false, schema: Number(data.schema) || 0, items: [], errors: ['нет массива items'], warnings: warnings, migrated: false }
  }

  var schema = Number(data.schema) || 1
  var migrated = false

  for (var i = 0; i < data.items.length; i++) {
    var raw = data.items[i]
    var item

    try {
      item = schema >= 2 ? normalizeItem(raw, i) : migrateV1Item(raw, i)
    }
    catch (e) {
      errors.push('запись ' + i + ': ' + (e && e.message ? e.message : e))
      continue
    }

    if (!item) {
      var label = raw && raw.id ? raw.id : '#' + i

      if (schema >= 2) errors.push('запись ' + label + ' пропущена: нет названия или валидных источников')
      else {
        errors.push('запись ' + label + ' пропущена: нет названия или валидных потоков')
        migrated = true
      }

      continue
    }

    // Deduplicate by id: the first definition wins and the duplicate is noted.
    var duplicate = false

    for (var j = 0; j < items.length; j++) {
      if (items[j].id === item.id) duplicate = true
    }

    if (duplicate) {
      warnings.push('дубликат id ' + item.id + ' пропущен')
      continue
    }

    if (schema < 2) migrated = true

    items.push(item)
  }

  return {
    ok: items.length > 0,
    schema: schema,
    items: items,
    errors: errors,
    warnings: warnings,
    migrated: migrated
  }
}

/**
 * Serialize items back to a v2 document.
 */
function serialize(items, extra) {
  var normalized = []

  for (var i = 0; i < (items || []).length; i++) {
    var item = normalizeItem(items[i], i)

    if (item) normalized.push(item)
  }

  return util.assign({
    schema: SCHEMA,
    updated: new Date().toISOString().slice(0, 10),
    items: normalized
  }, extra || {})
}

/**
 * Count helpers for reports.
 */
function stats(items) {
  var sources = 0
  var byProvider = {}
  var byMode = {}
  var verified = 0

  for (var i = 0; i < (items || []).length; i++) {
    var list = items[i].sources || []

    sources += list.length

    for (var j = 0; j < list.length; j++) {
      var source = list[j]

      byProvider[source.provider] = (byProvider[source.provider] || 0) + 1
      byMode[source.playback_mode] = (byMode[source.playback_mode] || 0) + 1
      if (source.verified) verified++
    }
  }

  return {
    items: (items || []).length,
    sources: sources,
    verified: verified,
    byProvider: byProvider,
    byMode: byMode
  }
}

module.exports = {
  SCHEMA: SCHEMA,
  MODES: MODES,
  parse: parse,
  serialize: serialize,
  normalizeItem: normalizeItem,
  normalizeSource: normalizeSource,
  stats: stats,
  yearOf: yearOf,
  idOf: idOf
}

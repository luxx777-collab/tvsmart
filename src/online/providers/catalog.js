/**
 * OpenCatalogProvider - the TVSMART open catalog.
 *
 * data/catalog.json is bundled into online.js at build time (so the catalog
 * works even when the network is down) and is also published on GitHub Pages.
 * At runtime the plugin refreshes it from Pages; if the refresh fails the
 * bundled copy is used and the reason is recorded in diagnostics.
 *
 * The catalog now uses schema 2 (see core/catalog-schema.js). A v1 file is
 * migrated on read, so an old published catalog keeps working.
 *
 * The catalog contains only films with open licenses, hosted by archive.org
 * and by verified public test streams.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var manifest = require('../core/manifest')
var catalogSchema = require('../core/catalog-schema')
var streamId = require('../core/stream-id')
var matcher = require('../core/matcher')
var store = require('../core/store')
var common = require('./common')

var REMOTE_URL = 'https://luxx777-collab.github.io/tvsmart/data/catalog.json'
var BUNDLED = require('../../../data/catalog.json')

var PROVIDER = {
  id: 'open',
  name: 'Открытый каталог',
  description: 'Фильмы Creative Commons и общественного достояния, каталог обновляется с GitHub Pages',
  kind: 'open',
  enabled: true,
  status: 'ready'
}

var state = {
  data: BUNDLED,
  parsed: null,
  source: 'bundled',
  at: '',
  errors: [],
  warnings: []
}

function parseDocument(data) {
  return catalogSchema.parse(data)
}

function validate(data) {
  var result = parseDocument(data)

  return result.ok
}

function normalize(raw) {
  // raw is already a catalog v2 item; keep its sources but expose a provider item.
  var item = common.normalizeItem(PROVIDER, {
    id: raw.id,
    title: raw.title,
    original_title: raw.original_title || '',
    year: raw.year || '',
    type: raw.type || 'movie',
    runtime: raw.runtime || 0,
    author: raw.sources && raw.sources[0] ? raw.sources[0].author : '',
    license: raw.sources && raw.sources[0] ? raw.sources[0].license : '',
    licenseUrl: raw.sources && raw.sources[0] ? raw.sources[0].license_url : '',
    sourceUrl: raw.sources && raw.sources[0] ? raw.sources[0].page_url : '',
    poster: raw.poster || '',
    description: raw.description || '',
    genres: raw.genres || [],
    imdb_id: raw.imdb_id || '',
    tmdb_id: raw.tmdb_id || '',
    kinopoisk_id: raw.kinopoisk_id || '',
    streams: []
  })

  item.sources = raw.sources || []
  item.schema_sources = raw.sources || []

  return item
}

function document() {
  if (!state.parsed) state.parsed = parseDocument(state.data)

  return state.parsed
}

function items() {
  var parsed = document()
  var list = []

  for (var i = 0; i < parsed.items.length; i++) list.push(normalize(parsed.items[i]))

  return list
}

function refresh(options) {
  options = options || {}

  return http.json(REMOTE_URL, {
    timeout: options.timeout || 7000,
    retries: 0,
    token: options.token,
    cache: options.cache === false ? null : { key: 'tvsmart-catalog', ttl: 5 * 60 * 1000 }
  }).then(function (result) {
    var parsed = parseDocument(result.data)

    if (!parsed.ok) {
      var error = new Error('Каталог получен, но ни одна запись не прошла проверку схемы')

      error.code = 'schema'
      error.details = parsed.errors

      throw error
    }

    state.data = result.data
    state.parsed = parsed
    state.source = 'network'
    state.at = new Date().toISOString()
    state.errors = parsed.errors
    state.warnings = parsed.warnings

    store.setCatalogMeta({
      source: 'network',
      count: parsed.items.length,
      schema: parsed.schema,
      errors: parsed.errors.length,
      ms: result.meta ? result.meta.ms : 0,
      updated: result.data.updated || ''
    })

    store.diagPush('catalog', 'каталог обновлён с GitHub Pages: ' + parsed.items.length + ' фильмов, schema ' + parsed.schema +
      (parsed.migrated ? ' (миграция v1→v2)' : ''))

    return {
      ok: true,
      source: 'network',
      count: parsed.items.length,
      schema: parsed.schema,
      errors: parsed.errors,
      ms: result.meta ? result.meta.ms : 0
    }
  }).catch(function (error) {
    state.source = 'bundled'
    state.parsed = null
    state.errors = [error.code === 'cors'
      ? 'CORS/сеть: используется встроенная копия каталога'
      : (error.message || String(error))]

    store.setCatalogMeta({
      source: 'bundled',
      count: (BUNDLED.items || []).length,
      error: state.errors[0]
    })

    store.diagPush('catalog', 'обновление не удалось, встроенная копия: ' + state.errors[0])

    return {
      ok: false,
      source: 'bundled',
      count: (BUNDLED.items || []).length,
      error: state.errors[0]
    }
  })
}

function init() {
  return refresh().then(function () {
    return true
  })
}

function list() {
  return items()
}

function search(query) {
  var all = items()
  var results = matcher.matchAll(query, all)
  var found = []

  for (var i = 0; i < results.length; i++) {
    if (!results[i].match.confident) continue

    var item = results[i].item

    item.match = {
      score: results[i].match.score,
      method: results[i].match.method,
      reasons: results[i].match.reasons
    }

    found.push(item)
  }

  return Promise.resolve(found)
}

/**
 * The catalog UI also wants a manual list of partial matches, so the user can
 * pick deliberately when a title is ambiguous.
 */
function searchManual(query) {
  var all = items()
  var results = matcher.matchAll(query, all)
  var found = []

  for (var i = 0; i < results.length; i++) {
    if (results[i].match.confident) continue
    if (results[i].match.score < 25) continue

    var item = results[i].item

    item.match = {
      score: results[i].match.score,
      method: results[i].match.method,
      reasons: results[i].match.reasons,
      partial: true
    }

    found.push(item)
  }

  return found
}

function getSeasons() {
  return Promise.resolve([])
}

function getEpisodes() {
  return Promise.resolve([])
}

function getVoices(item) {
  return getStreams(item).then(function (streams) {
    return common.voicesOf(streams)
  })
}

function getStreams(item, options) {
  options = options || {}

  var source = null
  var all = items()

  for (var i = 0; i < all.length; i++) {
    if (all[i].id === item.id) source = all[i]
  }

  if (!source) return Promise.resolve([])

  var rawSources = source.sources || []
  var streams = []

  for (var j = 0; j < rawSources.length; j++) {
    streams.push(common.normalizeStream(PROVIDER, source, rawSources[j]))
  }

  return expandHls(streams, source, options)
}

/**
 * Expand an HLS master into its real renditions, keeping the master as a
 * fallback. The rendition IDs are derived from provider/movie/quality/audio,
 * never from a hardcoded file name.
 */
function expandHls(streams, source, options) {
  var master = null

  for (var i = 0; i < streams.length; i++) {
    if (streams[i].type === 'hls' && !streams[i].variant_of) master = streams[i]
  }

  if (!master) return Promise.resolve(streams)
  if (master.renditions_loaded) return Promise.resolve(streams)

  return http.text(master.url, {
    timeout: 8000,
    retries: 0,
    token: options.token,
    cache: { key: 'tvsmart-hls-' + master.url, ttl: 10 * 60 * 1000 }
  }).then(function (result) {
    var variants = manifest.parseMaster(result.data, master.url)
    var expanded = []

    if (!variants.length) {
      // Not a master playlist: keep the media playlist as the single stream.
      for (var s = 0; s < streams.length; s++) {
        if (streams[s].id === master.id) streams[s].renditions_loaded = true
      }

      return streams
    }

    for (var v = 0; v < variants.length; v++) {
      var id = streamId.hlsId({
        provider: PROVIDER.id,
        movieId: source.id,
        height: variants[v].height,
        quality: variants[v].label,
        audioTrack: master.voice,
        url: variants[v].url
      })

      expanded.push(common.normalizeStream(PROVIDER, source, {
        id: id,
        url: variants[v].url,
        type: 'hls',
        quality: variants[v].label,
        height: variants[v].height,
        voice: master.voice,
        voiceLang: master.voiceLang,
        original: master.original,
        ads: false,
        probeMs: result.meta ? result.meta.ms : 0,
        parentId: master.id,
        parentUrl: master.url,
        note: 'HLS · ' + variants[v].label + (variants[v].bandwidth ? ' · ' + Math.round(variants[v].bandwidth / 1000) + ' кбит/с' : '')
      }))
    }

    if (!expanded.length) return streams

    // The master stays available so adaptive playback is still possible.
    var output = []

    for (var f = 0; f < streams.length; f++) {
      if (streams[f].id !== master.id) output.push(streams[f])
    }

    for (var e = 0; e < expanded.length; e++) output.push(expanded[e])

    master.renditions_loaded = true
    output.push(master)

    return output
  }).catch(function () {
    return streams
  })
}

function resolveStream(stream, options) {
  options = options || {}

  if (!stream) return Promise.reject(new Error('Нет потока открытого каталога'))

  return Promise.resolve(util.assign({}, stream, {
    provider: PROVIDER.id,
    providerName: PROVIDER.name,
    pageUrl: stream.pageUrl || stream.sourceUrl || '',
    playbackMode: stream.type === 'hls' ? 'native_hls' : 'native_mp4'
  }))
}

function healthCheck() {
  return refresh({ cache: false, timeout: 6000 }).then(function (result) {
    return {
      ok: result.ok,
      status: result.ok ? 'ok' : 'unknown',
      detail: result.ok
        ? 'Каталог с GitHub Pages: ' + result.count + ' фильмов, schema ' + result.schema + ', ' + util.humanMs(result.ms)
        : 'Сеть недоступна, работает встроенная копия (' + result.count + ' фильмов)',
      ms: result.ms || 0
    }
  })
}

function destroy() {
  state.parsed = null

  return Promise.resolve(true)
}

function stateInfo() {
  var parsed = document()

  return {
    source: state.source,
    at: state.at,
    error: state.errors.length ? state.errors[0] : '',
    errors: state.errors,
    warnings: state.warnings,
    schema: parsed.schema,
    count: parsed.items.length
  }
}

module.exports = {
  id: PROVIDER.id,
  name: PROVIDER.name,
  description: PROVIDER.description,
  kind: PROVIDER.kind,
  enabled: PROVIDER.enabled,
  status: PROVIDER.status,
  REMOTE_URL: REMOTE_URL,
  init: init,
  refresh: refresh,
  list: list,
  search: search,
  searchManual: searchManual,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  validate: validate,
  state: stateInfo
}

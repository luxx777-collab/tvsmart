/**
 * TVSMART Online - Internet Archive provider.
 *
 * Films are curated in data/sources/archives.json (identifier + licence
 * expectations). The provider never trusts that file blindly: on init it asks
 * archive.org/metadata for the real title, duration, licence and MP4 files.
 * A film only becomes playable when a real MP4 with a real height exists.
 *
 * One film has several qualities (480p/720p/1080p) but stays one card: the
 * sources list holds each rendition, so the user picks quality without seeing
 * the same film three times.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var archive = require('../core/archive')
var catalogSchema = require('../core/catalog-schema')
var store = require('../core/store')
var common = require('./common')

var CURATED = require('../../../data/sources/archives.json')

var PROVIDER = {
  id: 'archive',
  name: 'Internet Archive',
  description: 'Полнометражные фильмы в общественном достоянии с archive.org',
  kind: 'archive',
  enabled: true,
  status: 'ready'
}

var state = {
  films: null,
  at: '',
  error: '',
  refreshed: 0
}

function curated() {
  return (CURATED && CURATED.archives) || []
}

function buildItem(entry, data, options) {
  options = options || {}

  var film = archive.toFilm(entry.identifier, data)
  var minDuration = Number(entry.min_duration) || 0

  if (!film.versions.length) {
    return { error: 'нет MP4 с известным разрешением' }
  }

  if (minDuration && film.duration && film.duration < minDuration) {
    return { error: 'продолжительность ' + film.duration + ' с меньше ожидаемой ' + minDuration + ' с' }
  }

  if (!film.license.url && !entry.license_url) {
    return { error: 'лицензия не подтверждена ни в метаданных, ни в курируемом списке' }
  }

  var streams = archive.streamsOf(film)

  for (var i = 0; i < streams.length; i++) {
    streams[i].license = entry.license || film.license.name || ''
    streams[i].license_url = entry.license_url || film.license.url || ''
    streams[i].author = entry.author || film.creator || ''
    streams[i].note = 'archive.org · ' + streams[i].quality + ' · ' + (entry.author || film.creator || 'автор не указан')
  }

  var item = common.normalizeItem(PROVIDER, {
    id: entry.id || entry.identifier,
    title: entry.title || film.title,
    original_title: entry.original_title || film.title,
    year: entry.year || film.year || '',
    type: 'movie',
    runtime: film.duration || 0,
    author: entry.author || film.creator || '',
    license: entry.license || film.license.name || '',
    licenseUrl: entry.license_url || film.license.url || '',
    sourceUrl: film.pageUrl,
    poster: film.poster,
    description: entry.description || film.description,
    genres: entry.genres || [],
    language: entry.language || film.language || '',
    rightsNote: entry.rights_note || '',
    monetization: false,
    verified: options.verified === true,
    streams: streams
  })

  item.streams = streams
  item.identifier = entry.identifier
  item.checkedAt = new Date().toISOString()

  return { item: item, film: film }
}

/**
 * Fetch and verify every curated film. Requests are sequential on purpose:
 * archive.org asks clients not to hammer the metadata endpoint, and this runs
 * once per session / once per import.
 */
function load(options) {
  options = options || {}

  var list = curated()
  var items = []
  var problems = []
  var token = options.token

  function step(index) {
    if (index >= list.length) {
      state.films = items
      state.at = new Date().toISOString()
      state.error = problems.length && !items.length ? problems[0].error : ''
      state.refreshed = items.length

      return Promise.resolve({ items: items, problems: problems })
    }

    var entry = list[index]

    return http.json(archive.metadataUrl(entry.identifier), {
      timeout: options.timeout || 15000,
      retries: 1,
      token: token,
      cache: options.cache === false ? null : { key: 'tvsmart-archive-' + entry.identifier, ttl: 6 * 60 * 60 * 1000 }
    }).then(function (result) {
      var built = buildItem(entry, result.data, { verified: true })

      if (built.item) items.push(built.item)
      else problems.push({ id: entry.identifier, error: built.error })

      return step(index + 1)
    }).catch(function (error) {
      problems.push({ id: entry.identifier, error: error.message || String(error) })

      return step(index + 1)
    })
  }

  return step(0)
}

function init() {
  return load({}).then(function (result) {
    store.diagPush('archive', 'проверено ' + curated().length + ' фильмов, доступно ' + result.items.length +
      (result.problems.length ? ', проблем: ' + result.problems.length : ''))

    return result.items.length > 0
  })
}

function ensure() {
  if (state.films) return Promise.resolve(state.films)

  return load({}).then(function (result) {
    return result.items
  })
}

function list() {
  return state.films || []
}

function items() {
  return list()
}

function toProviderItem(item) {
  return common.normalizeItem(PROVIDER, util.assign({}, item, { streams: item.sources || item.streams || [] }))
}

function search(query) {
  return ensure().then(function (films) {
    var matcher = require('../core/matcher')
    var results = matcher.matchAll(query, films)

    var found = []

    for (var i = 0; i < results.length; i++) {
      var match = results[i].match

      // Only confident matches are returned from a card search. Partial
      // matches are offered by the UI as a manual choice, never auto-played.
      if (!match.confident) continue

      var item = toProviderItem(results[i].item)

      item.match = {
        score: match.score,
        method: match.method,
        reasons: match.reasons
      }

      found.push(item)
    }

    return found
  })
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

function getStreams(item) {
  return ensure().then(function (films) {
    var source = null

    for (var i = 0; i < films.length; i++) {
      if (films[i].id === item.id || films[i].identifier === item.id) source = films[i]
    }

    if (!source) return []

    var streams = []

    for (var j = 0; j < source.streams.length; j++) {
      var stream = common.normalizeStream(PROVIDER, source, source.streams[j])

      stream.itemId = source.id
      stream.license = source.license
      stream.licenseUrl = source.licenseUrl
      stream.author = source.author
      stream.pageUrl = source.sourceUrl
      stream.ads = false
      stream.monetization = false

      streams.push(stream)
    }

    return streams
  })
}

function resolveStream(stream) {
  if (!stream || !stream.url) return Promise.reject(new Error('Нет адреса потока archive.org'))

  if (!util.isHttps(stream.url)) return Promise.reject(new Error('archive.org: адрес не HTTPS'))

  // archive.org direct links are stable; nothing to sign or refresh.
  return Promise.resolve(util.assign({}, stream, {
    provider: PROVIDER.id,
    providerName: PROVIDER.name,
    playbackMode: 'native_mp4',
    pageUrl: stream.pageUrl || ''
  }))
}

function healthCheck() {
  var sample = curated()[0]

  if (!sample) {
    return Promise.resolve({ ok: false, status: 'error', detail: 'Список архивов пуст', ms: 0 })
  }

  var started = util.now()

  return http.json(archive.metadataUrl(sample.identifier), {
    timeout: 8000,
    retries: 0
  }).then(function (result) {
    var film = archive.toFilm(sample.identifier, result.data)
    var ok = film.versions.length > 0

    return {
      ok: ok,
      status: ok ? 'ok' : 'error',
      detail: ok
        ? 'archive.org metadata доступен · ' + film.title + ' · ' + film.versions.length + ' качеств'
        : 'metadata получен, но MP4 не найдены',
      ms: Math.round(util.now() - started)
    }
  }).catch(function (error) {
    return {
      ok: false,
      status: error.code === 'cors' ? 'unknown' : 'error',
      detail: 'archive.org недоступен: ' + (error.message || error),
      ms: Math.round(util.now() - started)
    }
  })
}

function destroy() {
  state.films = null

  return Promise.resolve(true)
}

module.exports = {
  id: PROVIDER.id,
  name: PROVIDER.name,
  description: PROVIDER.description,
  kind: PROVIDER.kind,
  enabled: PROVIDER.enabled,
  status: PROVIDER.status,
  init: init,
  load: load,
  ensure: ensure,
  list: list,
  items: items,
  search: search,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  buildItem: buildItem,
  curated: curated,
  schema: catalogSchema,
  state: function () {
    return {
      films: list().length,
      curated: curated().length,
      at: state.at,
      error: state.error
    }
  }
}

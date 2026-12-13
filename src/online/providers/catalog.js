/**
 * OpenCatalogProvider - the TVSMART open catalog.
 *
 * data/catalog.json is bundled into online.js at build time (so the catalog
 * works even when the network is down) and is also published on GitHub Pages.
 * At runtime the plugin refreshes it from Pages; if the refresh fails the
 * bundled copy is used and the reason is recorded in diagnostics.
 *
 * The catalog contains only films with open licenses, hosted by archive.org.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var manifest = require('../core/manifest')
var store = require('../core/store')
var common = require('./common')

var REMOTE_URL = 'https://luxx777-collab.github.io/tvsmart/data/catalog.json'
var BUNDLED = require('../../../data/catalog.json')

var PROVIDER = {
  id: 'open',
  name: 'Открытый каталог',
  description: 'Фильмы Creative Commons с archive.org, каталог обновляется с GitHub Pages',
  kind: 'open',
  enabled: true,
  status: 'ready'
}

var state = {
  data: BUNDLED,
  source: 'bundled',
  at: '',
  error: ''
}

function validate(data) {
  if (!data || !util.isArray(data.items)) return false
  if (!data.items.length) return false

  for (var i = 0; i < data.items.length; i++) {
    var item = data.items[i]

    if (!item || !item.id || !item.title || !util.isArray(item.streams) || !item.streams.length) return false
    if (!/^https:\/\//i.test(item.streams[0].url || '')) return false
  }

  return true
}

function normalize(raw) {
  var item = common.normalizeItem(PROVIDER, {
    id: raw.id,
    title: raw.title,
    original_title: raw.original_title || '',
    year: raw.year || '',
    type: raw.type || 'movie',
    runtime: raw.runtime || 0,
    author: raw.author || '',
    license: raw.license || '',
    licenseUrl: raw.license_url || '',
    sourceUrl: raw.source_url || '',
    poster: raw.poster || '',
    description: raw.description || '',
    genres: raw.genres || [],
    hls: raw.hls === true,
    streams: raw.streams || []
  })

  return item
}

function items() {
  var list = []
  var raw = (state.data && state.data.items) || []

  for (var i = 0; i < raw.length; i++) list.push(normalize(raw[i]))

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
    if (!validate(result.data)) {
      var error = new Error('Каталог получен, но структура не прошла проверку')

      error.code = 'schema'
      throw error
    }

    state.data = result.data
    state.source = 'network'
    state.at = new Date().toISOString()
    state.error = ''

    store.setCatalogMeta({
      source: 'network',
      count: result.data.items.length,
      ms: result.meta ? result.meta.ms : 0,
      updated: result.data.updated || ''
    })

    store.diagPush('catalog', 'каталог обновлён с GitHub Pages: ' + result.data.items.length + ' фильмов')

    return {
      ok: true,
      source: 'network',
      count: result.data.items.length,
      ms: result.meta ? result.meta.ms : 0
    }
  }).catch(function (error) {
    state.source = 'bundled'
    state.error = error.code === 'cors'
      ? 'CORS/сеть: используется встроенная копия каталога'
      : (error.message || String(error))

    store.setCatalogMeta({
      source: 'bundled',
      count: (BUNDLED.items || []).length,
      error: state.error
    })

    store.diagPush('catalog', 'обновление не удалось, встроенная копия: ' + state.error)

    return {
      ok: false,
      source: 'bundled',
      count: (BUNDLED.items || []).length,
      error: state.error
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
  var needle = util.normalizeTitle(query && (query.original_title || query.title || query.name || query.query))
  var year = String(query && (query.year || query.release_date || query.first_air_date) || '').slice(0, 4)
  var all = items()
  var found = []

  if (!needle && !year) return Promise.resolve(found)

  for (var i = 0; i < all.length; i++) {
    var item = all[i]
    var haystack = util.normalizeTitle([item.title, item.original_title].join(' '))
    var yearMatch = item.year && year && String(item.year).indexOf(year) > -1

    if (needle && needle.length >= 4 && haystack.indexOf(needle) > -1) found.push(item)
    else if (yearMatch && needle && util.normalizeTitle(item.title).indexOf(needle) > -1) found.push(item)
  }

  return Promise.resolve(found)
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

  var streams = []

  for (var j = 0; j < source.streams.length; j++) {
    streams.push(common.normalizeStream(PROVIDER, source, source.streams[j]))
  }

  if (!source.hls) return Promise.resolve(streams)

  var master = streams[0]

  if (!master) return Promise.resolve(streams)

  return http.text(master.url, {
    timeout: 8000,
    retries: 0,
    token: options.token,
    cache: { key: 'tvsmart-hls-' + master.url, ttl: 10 * 60 * 1000 }
  }).then(function (result) {
    var variants = manifest.parseMaster(result.data, master.url)
    var expanded = []

    for (var v = 0; v < variants.length; v++) {
      expanded.push(common.normalizeStream(PROVIDER, source, {
        id: 'open-bbb-hls-' + variants[v].height + 'p',
        url: variants[v].url,
        type: 'hls',
        quality: variants[v].label,
        voice: master.voice,
        voiceLang: master.voiceLang,
        original: master.original,
        ads: false,
        probeMs: result.meta ? result.meta.ms : 0,
        note: 'Mux, ' + Math.round(variants[v].bandwidth / 1000) + ' кбит/с'
      }))
    }

    return expanded.length ? expanded : streams
  }).catch(function () {
    return streams
  })
}

function resolveStream(stream) {
  return Promise.resolve(stream)
}

function healthCheck() {
  return refresh({ cache: false, timeout: 6000 }).then(function (result) {
    return {
      ok: result.ok,
      status: result.ok ? 'ok' : 'unknown',
      detail: result.ok
        ? 'Каталог с GitHub Pages: ' + result.count + ' фильмов, ' + util.humanMs(result.ms)
        : 'Сеть недоступна, работает встроенная копия (' + result.count + ' фильмов)',
      ms: result.ms || 0
    }
  })
}

function destroy() {
  return Promise.resolve(true)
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
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  state: function () {
    return {
      source: state.source,
      at: state.at,
      error: state.error,
      count: items().length
    }
  }
}

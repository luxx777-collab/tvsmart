/**
 * DirectUrlProvider - a single user supplied HTTPS link.
 *
 * The address is never stored in the repository and never sent anywhere except
 * to the server the user explicitly entered. Only https:// is accepted.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var manifest = require('../core/manifest')
var store = require('../core/store')
var common = require('./common')

var PROVIDER = {
  id: 'direct',
  name: 'Прямая ссылка',
  description: 'Собственный HTTPS-адрес MP4, M3U8 или MPD',
  kind: 'direct',
  enabled: true,
  status: 'ready'
}

function hash(value) {
  var result = 5381
  var text = String(value || '')

  for (var i = 0; i < text.length; i++) result = ((result << 5) + result + text.charCodeAt(i)) >>> 0

  return result.toString(36)
}

function itemFromUrl(url) {
  var quality = 'auto'
  var match = String(url || '').match(/(\d{3,4})p/i)

  if (match) quality = match[1] + 'p'

  return common.normalizeItem(PROVIDER, {
    id: 'direct-' + hash(url),
    title: util.titleFromUrl(url),
    original_title: '',
    year: '',
    type: 'movie',
    runtime: 0,
    author: '',
    license: '',
    licenseUrl: '',
    sourceUrl: url,
    poster: '',
    description: 'Пользовательский адрес. Проверка выполняется только для этого адреса.',
    genres: [],
    quality: quality,
    streams: [
      {
        id: 'direct-stream-' + hash(url),
        url: url,
        type: util.guessType(url),
        quality: quality,
        voice: 'Оригинал',
        voiceLang: '',
        original: true,
        ads: false,
        note: 'Введён вручную'
      }
    ]
  })
}

function init() {
  return Promise.resolve(true)
}

function search() {
  return Promise.resolve([])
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

function probeStream(stream, token) {
  return http.probe(stream.url, token).then(function (result) {
    stream.probeMs = result.ms
    stream.verified = true
    stream.https = result.https
    stream.contentType = result.contentType
    stream.note = result.note + ' · HTTP ' + result.status + ' · ' + util.humanMs(result.ms)

    return result
  }).catch(function (error) {
    if (error.code === 'cors' || error.code === 'network') {
      stream.probeMs = error.ms || 0
      stream.verified = false
      stream.https = util.isHttps(stream.url)
      stream.note = 'Не проверено (CORS/сеть). MP4 может воспроизводиться; HLS требует CORS.'
      return null
    }

    error.message = 'Адрес недоступен: ' + error.message
    throw error
  })
}

function getStreams(item, options) {
  options = options || {}

  var url = (item && item.sourceUrl) || (item && item.streams && item.streams[0] && item.streams[0].url) || ''

  if (!url) return Promise.resolve([])

  if (url.indexOf('://') > -1 && !util.isHttps(url)) {
    return Promise.reject(new Error('Разрешены только HTTPS-адреса. HTTP не поддерживается из соображений безопасности.'))
  }

  if (url.indexOf('://') === -1) {
    return Promise.reject(new Error('Укажите полный адрес, начинающийся с https://'))
  }

  var stream = common.normalizeStream(PROVIDER, item, item.streams[0])
  var token = options.token

  return probeStream(stream, token).then(function (result) {
    if (!result) return [stream]

    if (stream.type !== 'hls') return [stream]

    return http.text(stream.url, {
      token: token,
      timeout: 8000,
      retries: 0,
      cache: { key: 'tvsmart-direct-hls-' + stream.url, ttl: 5 * 60 * 1000 }
    }).then(function (response) {
      var variants = manifest.parseMaster(response.data, stream.url)
      var list = []

      if (!variants.length) return [stream]

      for (var i = 0; i < variants.length; i++) {
        var copy = util.assign({}, stream)

        copy.id = stream.id + '-' + variants[i].height + 'p'
        copy.url = variants[i].url
        copy.quality = variants[i].label
        copy.probeMs = result.ms
        copy.note = 'Прямая ссылка, вариант ' + variants[i].label

        list.push(copy)
      }

      return list
    }).catch(function () {
      return [stream]
    })
  })
}

function resolveStream(stream) {
  return Promise.resolve(stream)
}

function healthCheck() {
  var url = store.directUrl()

  if (!url) {
    return Promise.resolve({
      ok: false,
      status: 'disabled',
      detail: 'Адрес не задан: Настройки → TVSMART → Прямая ссылка',
      ms: 0
    })
  }

  return probeStream({ url: url, type: util.guessType(url) }, null).then(function (result) {
    return {
      ok: !!(result && (result.manifest || result.ftyp)),
      status: result ? 'ok' : 'unknown',
      detail: result
        ? result.note + ' · ' + util.hostOf(url)
        : 'Проверка скрыта CORS. Воспроизведение проверит плеер.',
      ms: (result && result.ms) || 0
    }
  }).catch(function (error) {
    return {
      ok: false,
      status: 'error',
      detail: error.message || String(error),
      ms: 0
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
  init: init,
  search: search,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  itemFromUrl: itemFromUrl
}

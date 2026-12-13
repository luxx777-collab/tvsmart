/**
 * DemoProvider - real, openly licensed test videos.
 *
 * It exists to prove the whole pipeline (search -> streams -> player) with
 * material that is guaranteed to be free: Blender open movies and the public
 * Mux / W3C test files. No film studio content is ever referenced here.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var manifest = require('../core/manifest')
var streamId = require('../core/stream-id')
var common = require('./common')

var PROVIDER = {
  id: 'demo',
  name: 'Демо (открытые фильмы)',
  description: 'Встроенные открытые видео Blender Foundation и публичные тестовые потоки',
  kind: 'demo',
  enabled: true,
  status: 'ready'
}

var MP4_URL = 'https://archive.org/download/Caminandes1LlamaDrama/01_llama_drama_1080p.mp4'
var HLS_URL = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
var FILM_URL = 'https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4'

var ITEMS = [
  {
    id: 'demo-caminandes-mp4',
    title: 'Caminandes: Llama Drama (MP4-тест)',
    original_title: 'Caminandes 1: Llama Drama',
    year: 2013,
    type: 'movie',
    runtime: 90,
    author: 'Pablo Vázquez / Blender Foundation',
    license: 'CC BY 3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    sourceUrl: 'https://archive.org/details/Caminandes1LlamaDrama',
    poster: 'https://archive.org/services/img/Caminandes1LlamaDrama',
    description: 'Короткометражка Blender Foundation о ламе Коро. Используется как публичный тест MP4: файл 1080p отдаётся archive.org с поддержкой диапазонов байт.',
    genres: ['Анимация', 'Комедия'],
    streams: [
      {
        id: 'demo-caminandes-mp4-1',
        url: MP4_URL,
        type: 'mp4',
        quality: '1080p',
        voice: 'Оригинал',
        voiceLang: 'en',
        original: true,
        ads: false,
        note: 'archive.org, 1080p, CC BY 3.0'
      }
    ]
  },
  {
    id: 'demo-bbb-hls',
    title: 'Big Buck Bunny (HLS-тест)',
    original_title: 'Big Buck Bunny',
    year: 2008,
    type: 'movie',
    runtime: 0,
    author: 'Blender Foundation / Mux',
    license: 'CC BY 3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    sourceUrl: 'https://test-streams.mux.dev/',
    poster: 'https://archive.org/services/img/BigBuckBunny_124',
    description: 'Публичный HLS-поток Mux с несколькими качествами. Используется для проверки адаптивного воспроизведения.',
    genres: ['Анимация', 'Комедия'],
    streams: [
      {
        id: 'demo-bbb-hls-master',
        url: HLS_URL,
        type: 'hls',
        quality: 'auto',
        voice: 'Оригинал',
        voiceLang: 'en',
        original: true,
        ads: false,
        note: 'Mux test stream (master playlist)'
      }
    ]
  },
  {
    id: 'demo-ed',
    title: 'Elephants Dream',
    original_title: 'Elephants Dream',
    year: 2006,
    type: 'movie',
    runtime: 654,
    author: 'Orange Open Movie Project',
    license: 'CC BY 3.0 US',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/us/',
    sourceUrl: 'https://archive.org/details/ElephantsDream',
    poster: 'https://archive.org/services/img/ElephantsDream',
    description: 'Первый открытый фильм Blender Foundation. Фантастическая история двух героев внутри странной механической вселенной.',
    genres: ['Анимация', 'Фантастика'],
    streams: [
      {
        id: 'demo-ed-1',
        url: FILM_URL,
        type: 'mp4',
        quality: '240p',
        voice: 'Оригинал',
        voiceLang: 'en',
        original: true,
        ads: false,
        note: 'archive.org, 512 kb/s, измерено 426×240'
      }
    ]
  }
]

function items() {
  var list = []

  for (var i = 0; i < ITEMS.length; i++) list.push(common.normalizeItem(PROVIDER, ITEMS[i]))

  return list
}

function matches(item, query) {
  var needle = util.normalizeTitle(query)

  if (!needle) return false

  var haystack = [item.title, item.original_title, item.year].join(' ')

  return util.normalizeTitle(haystack).indexOf(needle) > -1
}

function init() {
  return Promise.resolve(true)
}

function search(query) {
  var found = []
  var list = items()

  for (var i = 0; i < list.length; i++) {
    if (matches(list[i], query && (query.original_title || query.title || query.name || query.query))) found.push(list[i])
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
  var list = items()

  for (var i = 0; i < list.length; i++) {
    if (list[i].id === item.id) source = list[i]
  }

  if (!source) return Promise.resolve([])

  var streams = []
  var token = options.token

  for (var j = 0; j < source.streams.length; j++) {
    streams.push(common.normalizeStream(PROVIDER, source, source.streams[j]))
  }

  var hls = null

  for (var k = 0; k < streams.length; k++) {
    if (streams[k].type === 'hls') hls = streams[k]
  }

  if (!hls || hls.url !== HLS_URL) return Promise.resolve(streams)

  var started = util.now()

  return http.text(HLS_URL, { token: token, timeout: 8000, retries: 0 }).then(function (result) {
    var variants = manifest.parseMaster(result.data, HLS_URL)
    var ms = Math.round(util.now() - started)

    if (!variants.length) return streams

    var expanded = []

    for (var v = 0; v < variants.length; v++) {
      expanded.push(common.normalizeStream(PROVIDER, source, {
        // Derived from film + height + audio, never a demo-specific literal.
        id: streamId.hlsId({
          provider: PROVIDER.id,
          movieId: source.id,
          height: variants[v].height,
          quality: variants[v].label,
          audioTrack: 'Оригинал',
          url: variants[v].url
        }),
        url: variants[v].url,
        type: 'hls',
        quality: variants[v].label,
        height: variants[v].height,
        voice: 'Оригинал',
        voiceLang: 'en',
        original: true,
        ads: false,
        probeMs: ms,
        parentId: streams[0].id,
        parentUrl: HLS_URL,
        note: 'Mux, ' + Math.round(variants[v].bandwidth / 1000) + ' кбит/с'
      }))
    }

    return expanded
  }).catch(function () {
    return streams
  })
}

function resolveStream(stream) {
  return Promise.resolve(stream)
}

function healthCheck() {
  return http.probe(HLS_URL, null).then(function (result) {
    return {
      ok: result.manifest === true,
      status: result.manifest ? 'ok' : 'error',
      detail: result.manifest
        ? 'HLS-манифест Mux доступен, HTTP ' + result.status + ', ' + util.humanMs(result.ms)
        : 'Ответ получен, но это не HLS-манифест',
      ms: result.ms
    }
  }).catch(function (error) {
    return {
      ok: false,
      status: error.code === 'cors' ? 'unknown' : 'error',
      detail: error.code === 'cors'
        ? 'Манифест скрыт CORS-политикой браузера. Воспроизведение проверяется плеером.'
        : 'Ошибка: ' + (error.message || error),
      ms: error.ms || 0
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
  _items: items
}

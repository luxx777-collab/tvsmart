/**
 * TVSMART Online - VK Видео provider.
 *
 * WHAT IS REAL HERE (verified 2026-12-13)
 * ---------------------------------------
 * With VK's anonymous token (no user login), `video.get` for a public group
 * returns real films with `files.mp4_2160 … mp4_144` and `files.hls`, plus an
 * official `player` embed URL. Tested end to end:
 *
 *   - the MP4 URL answered HTTP 206 video/mp4;
 *   - the official embed played the whole "Бриллиантовая рука" (5659 s,
 *     1280×720) and seeking to 300 s worked.
 *
 * BUT the token endpoint and api.vk.com send no CORS headers, so a Lampa page
 * cannot call them. This provider therefore reads a static index built at
 * release time by `tools/build-vk-index.js` (see the commentary there) from
 * GitHub Pages, which does allow cross-origin reads.
 *
 * The index stores the stable (owner_id, id, hash) triple. Playback uses the
 * official VK embed, which is the only mode that is legal, stable and does not
 * depend on a short-lived signed MP4 URL. A manual public VK URL is also
 * accepted, so the user is never forced to type a file link.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var vkApi = require('../core/vk-api')
var store = require('../core/store')
var matcher = require('../core/matcher')
var common = require('./common')

var BUNDLED = require('../../../data/sources/vk-index.json')
var REMOTE_URL = 'https://luxx777-collab.github.io/tvsmart/data/sources/vk-index.json'

var PROVIDER = {
  id: 'vk',
  name: 'VK Видео',
  description: 'Фильмы официальных сообществ VK в официальном плеере VK (индекс из публичного API)',
  kind: 'vk',
  enabled: true,
  status: 'ready'
}

var state = {
  items: null,
  updated: '',
  remote: false,
  error: ''
}

/* ------------------------------------------------------------------ */
/* Index                                                              */
/* ------------------------------------------------------------------ */

function sanitize(list) {
  var out = []

  for (var i = 0; i < (list || []).length; i++) {
    var item = list[i]

    if (!item || !item.owner_id || !item.id) continue
    if (!Number(item.duration)) continue
    if (item.enabled === false) continue

    out.push(item)
  }

  return out
}

function bundled() {
  return sanitize((BUNDLED && BUNDLED.items) || [])
}

function load() {
  if (state.items) return Promise.resolve(state.items)

  var fallback = bundled()

  return http.json(REMOTE_URL, { timeout: 9000, retries: 0 }).then(function (result) {
    var remote = sanitize(result && result.data && result.data.items)

    if (remote.length) {
      state.items = remote
      state.updated = result.data.updated || ''
      state.remote = true
      state.error = ''

      store.diagPush('vk', 'индекс с GitHub Pages: ' + remote.length + ' записей')

      return remote
    }

    state.items = fallback
    state.remote = false
    state.error = 'сеть вернула пустой индекс'

    return fallback
  }).catch(function (error) {
    state.items = fallback
    state.remote = false
    state.error = error && error.message ? error.message : String(error)

    store.diagPush('vk', 'индекс недоступен (' + state.error + '), встроенная копия: ' + fallback.length)

    return fallback
  })
}

function items() {
  return state.items || bundled()
}

/* ------------------------------------------------------------------ */
/* Item mapping                                                       */
/* ------------------------------------------------------------------ */

function toItem(record) {
  if (!record || !record.owner_id || !record.id) return null

  var externalId = record.owner_id + '_' + record.id
  var embed = record.embed_url || vkApi.embedUrl(record.owner_id, record.id, record.hash)

  var item = common.normalizeItem(PROVIDER, {
    id: 'vk-' + record.owner_id + '-' + record.id,
    title: record.title || ('VK Видео ' + externalId),
    original_title: record.original_title || '',
    year: Number(record.year) || 0,
    type: 'movie',
    runtime: Number(record.duration) || 0,
    author: record.author || '',
    license: '',
    licenseUrl: '',
    sourceUrl: record.page_url || vkApi.pageUrl(record.owner_id, record.id),
    poster: record.poster || '',
    description: record.official
      ? 'Официальная запись сообщества VK. Просмотр — в официальном плеере VK.'
      : 'Публичная видеозапись VK. Просмотр — в официальном плеере VK.',
    genres: [],
    external_id: 'vk:' + externalId,
    playbackMode: 'vk_embed',
    streams: []
  })

  item.owner_id = String(record.owner_id)
  item.video_id = String(record.id)
  item.accessHash = record.hash || ''
  item.externalVideoId = externalId
  item.embedUrl = embed
  item.pageUrl = item.sourceUrl
  item.official = record.official === true
  item.height = Number(record.height) || 0
  item.duration = Number(record.duration) || 0

  return item
}

/**
 * Build a playable item from a parsed public VK URL. Used by the manual path
 * and by the sources list, so the user never has to type a file address.
 */
function itemFromUrl(url, options) {
  options = options || {}

  var parsed = vkApi.parse(url)

  if (!parsed) return null

  var known = null

  for (var i = 0; i < items().length; i++) {
    if (String(items()[i].owner_id) === parsed.owner_id && String(items()[i].id) === parsed.video_id) {
      known = items()[i]
      break
    }
  }

  if (known) return toItem(known)

  var title = options.title || ('VK Видео ' + parsed.canonical_key.replace(/^vk:/, ''))

  var item = common.normalizeItem(PROVIDER, {
    id: 'vk-' + parsed.owner_id + '-' + parsed.video_id,
    title: title,
    original_title: '',
    year: '',
    type: 'movie',
    runtime: 0,
    author: '',
    license: '',
    licenseUrl: '',
    sourceUrl: parsed.page_url,
    poster: '',
    description: 'Публичная видеозапись VK. Просмотр — в официальном плеере VK.',
    genres: [],
    external_id: parsed.canonical_key,
    playbackMode: 'vk_embed',
    streams: []
  })

  item.owner_id = parsed.owner_id
  item.video_id = parsed.video_id
  item.accessHash = parsed.access_hash
  item.externalVideoId = parsed.owner_id + '_' + parsed.video_id
  item.embedUrl = parsed.embed_url
  item.pageUrl = parsed.page_url
  item.manual = true

  return item
}

/* ------------------------------------------------------------------ */
/* Search                                                             */
/* ------------------------------------------------------------------ */

function search(query) {
  if (!util.isObject(query)) return Promise.resolve([])

  return load().then(function (all) {
    var list = []

    for (var i = 0; i < all.length; i++) {
      var item = toItem(all[i])

      if (item) list.push(item)
    }

    var results = matcher.matchAll(query, list)
    var found = []

    for (var r = 0; r < results.length; r++) {
      if (!results[r].match.confident) continue

      results[r].item.match = {
        score: results[r].match.score,
        method: results[r].match.method,
        reasons: results[r].match.reasons
      }

      found.push(results[r].item)
    }

    return found
  })
}

/* ------------------------------------------------------------------ */
/* Streams                                                            */
/* ------------------------------------------------------------------ */

function getSeasons() {
  // VK group videos are individual films; there is no season object in the
  // index. An empty array here is the honest answer, not a fake season 1.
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
  if (!item) return Promise.resolve([])

  var owner = item.owner_id
  var video = item.video_id

  if (!owner || !video) {
    var parsed = vkApi.parse(item.sourceUrl || item.url || item.external_id || '')

    if (parsed) {
      owner = parsed.owner_id
      video = parsed.video_id
    }
  }

  if (!owner || !video) return Promise.resolve([])

  var hash = item.accessHash || ''

  var stream = common.normalizeStream(PROVIDER, item, {
    id: 'vk-embed-' + owner + '-' + video,
    embedUrl: vkApi.embedUrl(owner, video, hash),
    pageUrl: vkApi.pageUrl(owner, video),
    playbackMode: 'vk_embed',
    type: 'embed',
    quality: 'auto',
    voice: 'Оригинал',
    voiceId: 'original',
    original: true,
    ads: true, // VK shows its own advertising; TVSMART never removes it.
    externalVideoId: owner + '_' + video,
    note: 'Официальный плеер VK. Прямой подписанный файл не сохраняется и не передаётся в обход плеера.'
  })

  stream.itemId = item.id
  stream.ownerId = String(owner)
  stream.videoId = String(video)
  stream.accessHash = hash

  return Promise.resolve([stream])
}

function resolveStream(stream) {
  if (!stream) return Promise.reject(new Error('VK: нет потока'))

  var owner = stream.ownerId
  var video = stream.videoId
  var hash = stream.accessHash || ''

  if (!owner || !video) {
    var parsed = vkApi.parse(stream.externalVideoId || stream.pageUrl || stream.url || '')

    if (!parsed) return Promise.reject(new Error('VK: не удалось разобрать публичную ссылку'))

    owner = parsed.owner_id
    video = parsed.video_id
    hash = hash || parsed.access_hash
  }

  var embed = vkApi.embedUrl(owner, video, hash)

  if (!vkApi.isVkHost(util.hostOf(embed))) {
    return Promise.reject(new Error('VK: embed-адрес не принадлежит домену VK'))
  }

  return Promise.resolve(util.assign({}, stream, {
    embedUrl: embed,
    pageUrl: vkApi.pageUrl(owner, video),
    playbackMode: 'vk_embed'
  }))
}

/* ------------------------------------------------------------------ */
/* Health and state                                                   */
/* ------------------------------------------------------------------ */

function init() {
  return load().then(function () { return true }).catch(function () { return true })
}

function list() {
  var all = items()
  var out = []

  for (var i = 0; i < all.length; i++) {
    var item = toItem(all[i])

    if (item) out.push(item)
  }

  return out
}

function healthCheck() {
  return new Promise(function (resolve) {
    var started = util.now()
    var all = items()

    if (!all.length) {
      resolve({ ok: false, status: 'empty', detail: 'Индекс VK пуст: нет подтверждённых записей', ms: 0 })
      return
    }

    http.text(vkApi.pageUrl(all[0].owner_id, all[0].id), { timeout: 6000, retries: 0 }).then(function (result) {
      resolve({
        ok: true,
        status: 'ok',
        detail: 'vk.com отвечает (HTTP ' + (result.meta.status || 0) + '), записей в индексе: ' + all.length,
        ms: Math.round(util.now() - started)
      })
    }).catch(function (error) {
      resolve({
        ok: false,
        status: error.code === 'cors' || error.code === 'timeout' ? 'unknown' : 'error',
        detail: 'vk.com: ' + (error.message || error) + ' · записей: ' + all.length,
        ms: Math.round(util.now() - started)
      })
    })
  })
}

function destroy() {
  state.items = null

  return Promise.resolve(true)
}

function groups() {
  return (BUNDLED && BUNDLED.groups) || []
}

function catalogState() {
  var all = items()

  return {
    updated: state.updated || (BUNDLED && BUNDLED.updated) || '',
    count: all.length,
    remote: state.remote,
    error: state.error
  }
}

module.exports = {
  id: PROVIDER.id,
  name: PROVIDER.name,
  description: PROVIDER.description,
  kind: PROVIDER.kind,
  enabled: PROVIDER.enabled,
  status: PROVIDER.status,
  init: init,
  list: list,
  search: search,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  itemFromUrl: itemFromUrl,
  groups: groups,
  catalogState: catalogState,
  load: load
}

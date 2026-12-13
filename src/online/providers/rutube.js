/**
 * TVSMART Online - RUTUBE provider.
 *
 * WHAT IS REAL HERE (verified 2026-12-13)
 * ---------------------------------------
 * RUTUBE publishes a public API (`rutube.ru/api/search/video/`,
 * `rutube.ru/api/video/<id>/`) with real full films and real season/episode
 * numbers for serials. The official embed player (`rutube.ru/play/embed/<id>`)
 * was opened in Chromium and actually played: `video.readyState === 4`,
 * duration 5973 s for "Бриллиантовая рука", seeking to 600 s worked.
 *
 * BUT the API sends no `Access-Control-Allow-Origin`, so a plugin running in a
 * Lampa page (GitHub Pages origin) cannot call it directly: the browser blocks
 * the response. Node has no CORS, so `tools/build-rutube-index.js` harvests the
 * API at build time into `data/sources/rutube-index.json`, which GitHub Pages
 * serves with `Access-Control-Allow-Origin: *` (verified).
 *
 * So discovery is: static index (real IDs and durations) -> official iframe.
 * There is no runtime scraping and no re-hosting of video.
 *
 * Playback is ALWAYS in RUTUBE's own iframe (playback/rutube-embed.js). The
 * plugin never hands a RUTUBE page/embed URL to Lampa.Player.play as if it were
 * an MP4.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var rutubeUrl = require('../core/rutube-url')
var rutubeTitle = require('../core/rutube-title')
var rutubeSearch = require('../core/rutube-search')
var store = require('../core/store')
var matcher = require('../core/matcher')
var common = require('./common')

// The bundled index is a fallback: the live copy from Pages is used when the
// network allows it, exactly like the open catalog.
var BUNDLED = require('../../../data/sources/rutube-index.json')

var REMOTE_URL = 'https://luxx777-collab.github.io/tvsmart/data/sources/rutube-index.json'

var PROVIDER = {
  id: 'rutube',
  name: 'RUTUBE',
  description: 'Фильмы и сериалы RUTUBE в официальном встроенном плеере (индекс из публичного API)',
  kind: 'rutube',
  enabled: true,
  status: 'ready'
}

var state = {
  items: null,
  updated: '',
  remote: false,
  error: '',
  at: 0
}

/* ------------------------------------------------------------------ */
/* Index                                                              */
/* ------------------------------------------------------------------ */

function sanitize(list) {
  var out = []

  for (var i = 0; i < (list || []).length; i++) {
    var item = list[i]

    if (!item || !item.id) continue
    if (!/^[a-f0-9]{32}$/i.test(String(item.id))) continue
    if (!Number(item.duration)) continue
    if (item.enabled === false) continue

    out.push(item)
  }

  return out
}

function bundled() {
  return sanitize((BUNDLED && BUNDLED.items) || [])
}

/**
 * Load the index once: network copy first, bundled copy as fallback.
 * A network failure is recorded but never hides the bundled records.
 */
function load() {
  if (state.items) return Promise.resolve(state.items)

  var fallback = bundled()

  return http.json(REMOTE_URL, { timeout: 9000, retries: 0 }).then(function (result) {
    var remote = sanitize(result && result.data && result.data.items)

    if (remote.length) {
      state.items = remote
      state.updated = (result.data.updated || '')
      state.remote = true
      state.error = ''

      store.diagPush('rutube', 'индекс с GitHub Pages: ' + remote.length + ' записей')

      return remote
    }

    state.items = fallback
    state.remote = false
    state.error = 'сеть вернула пустой индекс'
    store.diagPush('rutube', 'индекс: используется встроенная копия (' + fallback.length + ')')

    return fallback
  }).catch(function (error) {
    state.items = fallback
    state.remote = false
    state.error = error && error.message ? error.message : String(error)
    state.at = util.now()

    store.diagPush('rutube', 'индекс недоступен (' + state.error + '), встроенная копия: ' + fallback.length)

    return fallback
  })
}

function items() {
  return state.items || bundled()
}

/* ------------------------------------------------------------------ */
/* Item mapping                                                       */
/* ------------------------------------------------------------------ */

/**
 * A single film/episode record -> a normalised provider item.
 *
 * The public `identity` of a serial episode is stable: RUTUBE id. The
 * `series_title` groups episodes so getSeasons/getEpisodes can build a real
 * season list instead of returning empty arrays.
 */
function toItem(record) {
  var id = rutubeUrl.normalizeId(record.id)

  if (!id) return null

  var isSerial = record.type === 'serial' && record.season > 0 && record.episode > 0

  var item = common.normalizeItem(PROVIDER, {
    id: 'rutube-' + id,
    title: seriesName(record),
    original_title: '',
    year: Number(record.year) || 0,
    type: isSerial ? 'serial' : 'movie',
    runtime: Number(record.duration) || 0,
    author: record.author || '',
    license: '',
    licenseUrl: '',
    sourceUrl: rutubeUrl.pageUrl(id),
    poster: record.poster || '',
    description: record.official
      ? 'Официальная запись RUTUBE. Просмотр — во встроенном плеере RUTUBE.'
      : 'Публичная запись RUTUBE. Просмотр — во встроенном плеере RUTUBE.',
    genres: [],
    external_id: 'rutube:' + id,
    playbackMode: 'rutube_embed',
    streams: []
  })

  item.externalVideoId = id
  item.embedUrl = rutubeUrl.embedUrl(id)
  item.pageUrl = rutubeUrl.pageUrl(id)
  item.official = record.official === true
  item.seriesTitle = record.series_title || ''
  item.seasonNumber = Number(record.season) || 0
  item.episodeNumber = Number(record.episode) || 0
  item.duration = Number(record.duration) || 0

  // A live-search record already carries an explainable verdict; keep it so
  // the card menu can show why a result ranked where it did.
  if (record.match) {
    item.match = {
      score: Number(record.match.score) || 0,
      method: record.match.method || 'rutube-live',
      reasons: record.match.reasons || []
    }
  }

  return item
}

/**
 * The series name for grouping. For a film this is just the film title.
 * The RUTUBE uploaders write "Кухня, 1 сезон, 2 серия | START", so the title
 * has to be reduced to "Кухня" before it can be matched to a Lampa card.
 */
function seriesName(record) {
  if (record.type !== 'serial') return cleanName(record.title)

  return cleanName(record.series_title || record.title)
}

function cleanName(text) {
  return String(text || '')
    .replace(/[\u00ab\u00bb\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

/**
 * A derived series item (one card per series) that owns several episodes.
 * The card's external id is the first episode's id so a manual "open" still
 * works, but every episode is reachable through getEpisodes().
 */
function seriesItems(all) {
  var groups = {}
  var order = []

  for (var i = 0; i < all.length; i++) {
    var record = all[i]

    if (record.type !== 'serial') continue

    var key = util.normalizeTitle(record.series_title || record.title)

    if (!key) continue

    if (!groups[key]) {
      groups[key] = []
      order.push(key)
    }

    groups[key].push(record)
  }

  var out = []

  for (var k = 0; k < order.length; k++) {
    var list = groups[order[k]]

    // Numeric sort so 1,2,10,11 never becomes 1,10,11,2.
    list.sort(function (a, b) {
      if (a.season !== b.season) return a.season - b.season

      return a.episode - b.episode
    })

    var first = list[0]
    var item = toItem(first)

    if (!item) continue

    item.id = 'rutube-series-' + util.normalizeTitle(item.title).replace(/[^a-zа-я0-9]+/g, '-').replace(/^-+|-+$/g, '')
    item.type = 'serial'
    item.episodesTotal = list.length
    item.seasonsTotal = countSeasons(list)
    item.external_id = 'rutube-series:' + item.id
    item.seriesTitle = first.series_title || first.title
    item.sourceUrl = rutubeUrl.pageUrl(first.id)
    item.embedUrl = ''
    item.episodeRecords = list
    item.streams = []

    out.push(item)
  }

  return out
}

function countSeasons(list) {
  var seen = {}

  for (var i = 0; i < list.length; i++) seen[list[i].season] = true

  return Object.keys(seen).length
}

/* ------------------------------------------------------------------ */
/* Search                                                             */
/* ------------------------------------------------------------------ */

/**
 * A series record often has no release year (RUTUBE does not publish one for
 * an uploader's episode list). The generic matcher then subtracts a
 * "year unknown" penalty and a correct series would never be confident.
 *
 * For series the rule is therefore explicit and still strict: the normalised
 * series title must equal the card title exactly (or the matcher must already
 * be confident). A similar title never passes. A *known* year on both sides
 * that differs by more than one still rejects the record, so the remake of a
 * same-named series is not confused with the original.
 */
function seriesConfident(query, item, verdict) {
  if (verdict && verdict.confident) return verdict
  if (verdict && (verdict.conflict || verdict.method === 'id-conflict')) return verdict

  var wanted = []

  if (query.original_title) wanted.push(util.normalizeTitle(query.original_title))
  if (query.title) wanted.push(util.normalizeTitle(query.title))
  if (query.name) wanted.push(util.normalizeTitle(query.name))

  var names = matcher.titlesOf(item)
  var queryYear = parseInt(matcher.normalizeYear(query.year), 10) || 0
  var itemYear = parseInt(matcher.yearOf(item), 10) || 0

  if (queryYear && itemYear && Math.abs(queryYear - itemYear) > 1) return verdict

  for (var w = 0; w < wanted.length; w++) {
    if (!wanted[w]) continue

    for (var n = 0; n < names.length; n++) {
      if (util.normalizeTitle(names[n].text) !== wanted[w]) continue

      // A year difference of exactly one is normal (premiere vs release).
      var score = queryYear && itemYear ? (queryYear === itemYear ? 90 : 85) : 88

      return {
        score: score,
        method: 'series-title',
        confident: true,
        conflict: false,
        partial: false,
        reasons: ['название сериала совпало точно: "' + names[n].text + '"' +
          (itemYear ? ', год ' + itemYear : ', год в источнике не указан')]
      }
    }
  }

  return verdict
}

/**
 * Search the index. Films are matched strictly (confident only) so a card is
 * never resolved to a look-alike. Series additionally match on the series
 * title, because each episode's own title contains "1 сезон, 2 серия".
 *
 * When `options.live` is set (the «Искать в RUTUBE» card action), the official
 * search API is asked first and its films are added on top of the index. The
 * index stays as a fallback so a blocked live request never hides a known film.
 */
function search(query, options) {
  if (!util.isObject(query)) return Promise.resolve([])

  options = options || {}

  if (options.live === true) return liveAndIndex(query, options)

  return indexSearch(query)
}

function indexSearch(query) {
  return load().then(function (all) {
    return matchIndex(query, all)
  })
}

function matchIndex(query, all) {
  var films = []

  for (var i = 0; i < all.length; i++) {
    if (all[i].type === 'movie') {
      var item = toItem(all[i])

      if (item) films.push(item)
    }
  }

  var found = []
  var results = matcher.matchAll(query, films)

  for (var r = 0; r < results.length; r++) {
    if (!results[r].match.confident) continue

    results[r].item.match = {
      score: results[r].match.score,
      method: results[r].match.method,
      reasons: results[r].match.reasons
    }

    found.push(results[r].item)
  }

  var series = seriesItems(all)

  for (var s = 0; s < series.length; s++) {
    var verdict = seriesConfident(query, series[s], matcher.match(query, series[s]))

    if (!verdict || !verdict.confident) continue

    series[s].match = {
      score: verdict.score,
      method: verdict.method,
      reasons: verdict.reasons
    }

    found.push(series[s])
  }

  // A film outranks a series only by score; on a tie the film is simpler to
  // play, but both stay in the list for the user.
  found.sort(function (a, b) {
    return (b.match ? b.match.score : 0) - (a.match ? a.match.score : 0)
  })

  return found
}

/* ------------------------------------------------------------------ */
/* Live search (official RUTUBE API)                                  */
/* ------------------------------------------------------------------ */

/**
 * Can the current host run the dynamic search? Inside Lampa the request goes
 * through Lampa.Reguest.native (native HTTP on Android, no browser CORS). Node
 * tools call the same official API directly. Both are honest transports; no
 * own server, proxy or relay is involved.
 */
function liveConfigured() {
  if (typeof window === 'undefined') return true
  return !!(window.Lampa && typeof window.Lampa.Reguest === 'function')
}

/**
 * Ask the official search API for the card title (+ year).
 *
 * @param {object} query {title, year, ...}
 * @param {object} options {limit, base}
 * @returns {Promise<{ok:boolean, items:Array, error:string, code:string, url:string}>}
 */
function liveSearch(query, options) {
  options = options || {}

  var title = String(query && (query.title || query.name || query.original_title) || '').replace(/^\s+|\s+$/g, '')
  var year = String(query && query.year || '').slice(0, 4)
  var text = year ? title + ' ' + year : title

  if (!title) {
    return Promise.resolve({ ok: false, items: [], error: 'Пустой запрос', code: 'empty', url: '' })
  }

  var limit = Math.max(1, Math.min(50, Number(options.limit) || 50))
  var url = rutubeSearch.apiUrl(text, { limit: limit, page: 1 })

  // In Lampa always use the native request path. Outside the app (Node build
  // tools and tests) the same URL is fetched directly; there is no server of
  // our own and no relay setting in either case.
  var native = options.transport === 'native' ||
    (options.transport !== 'http' && typeof window !== 'undefined' &&
      !!window.Lampa && typeof window.Lampa.Reguest === 'function')
  var send = native
    ? http.nativeJson(url, { timeout: 12000 })
    : http.json(url, { timeout: 12000, retries: 0 })

  return send.then(function (result) {
    var payload = rutubeSearch.unwrap(result && result.data)
    var records = payload ? rutubeSearch.records(payload, query) : []

    if (!payload) {
      return {
        ok: false,
        items: [],
        error: 'Ответ не похож на выдачу RUTUBE',
        code: 'schema',
        url: url
      }
    }

    store.diagPush('rutube', 'живой поиск: «' + text + '» → ' + records.length + ' фильмов')

    return { ok: true, items: records.map(toItem).filter(Boolean), records: records, error: '', code: 'ok', url: url }
  }).catch(function (error) {
    var code = error && error.code ? error.code : 'error'
    var message = error && error.message ? error.message : String(error)

    store.diagPush('rutube', 'живой поиск не удался (' + code + '): ' + message)

    return { ok: false, items: [], error: message, code: code, url: url }
  })
}

/**
 * Live records first, then any confident index matches not already present.
 * A blocked live request is reported in diagnostics, never as "nothing found".
 */
function liveAndIndex(query, options) {
  return liveSearch(query, options).then(function (live) {
    return indexSearch(query).then(function (known) {
      var out = []
      var seen = {}

      for (var i = 0; i < live.items.length; i++) {
        var item = live.items[i]

        seen[String(item.externalVideoId)] = true
        item.live = true
        out.push(item)
      }

      for (var j = 0; j < known.length; j++) {
        var id = String(known[j].externalVideoId || '')

        if (id && seen[id]) continue

        out.push(known[j])
      }

      out.live = {
        ok: live.ok,
        error: live.error,
        code: live.code,
        url: live.url,
        count: live.items.length
      }

      return out
    })
  })
}

/* ------------------------------------------------------------------ */
/* Seasons and episodes                                               */
/* ------------------------------------------------------------------ */

function episodeRecordsOf(item) {
  if (!item) return []

  if (util.isArray(item.episodeRecords) && item.episodeRecords.length) return item.episodeRecords

  var all = items()
  var wanted = util.normalizeTitle(item.seriesTitle || item.title)

  return all.filter(function (record) {
    return record.type === 'serial' && util.normalizeTitle(record.series_title || record.title) === wanted
  })
}

/**
 * Real seasons from real episode records. Never invents a season.
 * @returns {Promise<Array<{season:number, episodes:number}>>}
 */
function getSeasons(item) {
  var records = episodeRecordsOf(item)

  if (!records.length) return Promise.resolve([])

  var map = {}

  for (var i = 0; i < records.length; i++) {
    var season = Number(records[i].season) || 1

    if (!map[season]) map[season] = 0

    map[season]++
  }

  var seasons = Object.keys(map).map(function (key) {
    return { season: Number(key), episodes: map[key] }
  })

  seasons.sort(function (a, b) { return a.season - b.season })

  return Promise.resolve(seasons)
}

/**
 * Real episodes of one season, numerically sorted by RUTUBE's own episode
 * number (not by array position, which changes between rebuilds).
 *
 * @param {object} item
 * @param {number|object} season season number or {season}
 * @returns {Promise<Array>}
 */
function getEpisodes(item, season) {
  var records = episodeRecordsOf(item)

  if (!records.length) return Promise.resolve([])

  var wanted = Number(season && (typeof season === 'object' ? season.season : season)) || 0
  var out = []

  for (var i = 0; i < records.length; i++) {
    var record = records[i]
    var recordSeason = Number(record.season) || 1

    if (wanted && recordSeason !== wanted) continue

    var id = rutubeUrl.normalizeId(record.id)

    if (!id) continue

    out.push({
      season: recordSeason,
      episode: Number(record.episode) || 0,
      title: cleanName(record.title),
      externalVideoId: id,
      embedUrl: rutubeUrl.embedUrl(id),
      pageUrl: rutubeUrl.pageUrl(id),
      duration: Number(record.duration) || 0,
      voice: 'Оригинал',
      voiceId: 'original',
      quality: 'auto'
    })
  }

  out.sort(function (a, b) {
    if (a.season !== b.season) return a.season - b.season

    return a.episode - b.episode
  })

  return Promise.resolve(out)
}

/* ------------------------------------------------------------------ */
/* Streams                                                            */
/* ------------------------------------------------------------------ */

function getVoices(item) {
  return getStreams(item).then(function (streams) {
    return common.voicesOf(streams)
  })
}

function getStreams(item, options) {
  if (!item) return Promise.resolve([])

  options = options || {}

  // An episode request carries explicit coordinates; otherwise the card's
  // own record is used.
  var episodeId = options.episodeId || options.externalVideoId || ''
  var id = rutubeUrl.normalizeId(episodeId || item.externalVideoId || item.external_id || item.sourceUrl || item.url || '')

  if (!id && item.episodeRecords && item.episodeRecords.length) {
    var wanted = Number(options.episode) || Number(item.episodeNumber) || 0
    var wantedSeason = Number(options.season) || Number(item.seasonNumber) || 0

    for (var i = 0; i < item.episodeRecords.length; i++) {
      var record = item.episodeRecords[i]

      if (wantedSeason && Number(record.season) !== wantedSeason) continue
      if (wanted && Number(record.episode) !== wanted) continue

      id = rutubeUrl.normalizeId(record.id)
      break
    }
  }

  if (!id) {
    var parsed = rutubeUrl.parse(item.sourceUrl || item.pageUrl || item.url || '')

    if (parsed) id = parsed.video_id
  }

  if (!id) return Promise.resolve([])

  var stream = common.normalizeStream(PROVIDER, item, {
    id: 'rutube-embed-' + id,
    embedUrl: rutubeUrl.embedUrl(id),
    pageUrl: rutubeUrl.pageUrl(id),
    playbackMode: 'rutube_embed',
    type: 'embed',
    quality: 'auto',
    voice: 'Оригинал',
    voiceId: 'original',
    original: true,
    ads: true, // RUTUBE shows its own advertising; TVSMART never removes it.
    externalVideoId: id,
    season: Number(options.season) || item.seasonNumber || 0,
    episode: Number(options.episode) || item.episodeNumber || 0,
    note: 'Официальный плеер RUTUBE. Прямой видеофайл не запрашивается.'
  })

  stream.itemId = item.id
  stream.externalVideoId = id

  return Promise.resolve([stream])
}

function resolveStream(stream) {
  if (!stream) return Promise.reject(new Error('RUTUBE: нет потока'))

  var id = rutubeUrl.normalizeId(stream.externalVideoId || stream.external_video_id || '')

  if (!id) {
    var parsed = rutubeUrl.parse(stream.embedUrl || stream.pageUrl || stream.url || '')

    if (!parsed) return Promise.reject(new Error('RUTUBE: не удалось разобрать публичную ссылку'))

    id = parsed.video_id
  }

  var embed = rutubeUrl.embedUrl(id)

  if (!rutubeUrl.isRutubeHost(util.hostOf(embed))) {
    return Promise.reject(new Error('RUTUBE: embed-адрес не принадлежит домену RUTUBE'))
  }

  return Promise.resolve(util.assign({}, stream, {
    embedUrl: embed,
    pageUrl: rutubeUrl.pageUrl(id),
    externalVideoId: id,
    playbackMode: 'rutube_embed'
  }))
}

/* ------------------------------------------------------------------ */
/* Manual URL and health                                              */
/* ------------------------------------------------------------------ */

function itemFromUrl(url, options) {
  options = options || {}

  var parsed = rutubeUrl.parse(url)

  if (!parsed) return null

  var match = null

  for (var i = 0; i < items().length; i++) {
    if (String(items()[i].id) === parsed.video_id) {
      match = items()[i]
      break
    }
  }

  if (match) return toItem(match)

  var item = toItem({
    id: parsed.video_id,
    title: options.title || ('RUTUBE ' + parsed.video_id),
    type: 'movie'
  })

  if (!item) return null

  item.manual = true

  return item
}

function init() {
  return load().then(function () { return true }).catch(function () { return true })
}

function list() {
  var all = items()
  var out = []
  var seenSeries = {}

  for (var i = 0; i < all.length; i++) {
    var item = toItem(all[i])

    if (!item) continue

    if (item.type === 'serial') {
      var key = util.normalizeTitle(item.seriesTitle || item.title)

      if (seenSeries[key]) continue

      seenSeries[key] = true
    }

    out.push(item)
  }

  return out
}

function healthCheck() {
  var url = rutubeUrl.pageUrl((items()[0] && items()[0].id) || '')

  return new Promise(function (resolve) {
    var started = util.now()

    if (!items().length) {
      resolve({ ok: false, status: 'empty', detail: 'Индекс RUTUBE пуст: нет подтверждённых записей', ms: 0 })
      return
    }

    http.text(url, { timeout: 6000, retries: 0 }).then(function (result) {
      resolve({
        ok: true,
        status: 'ok',
        detail: 'rutube.ru отвечает (HTTP ' + (result.meta.status || 0) + '), записей в индексе: ' + items().length,
        ms: Math.round(util.now() - started)
      })
    }).catch(function (error) {
      resolve({
        ok: false,
        status: error.code === 'cors' || error.code === 'timeout' ? 'unknown' : 'error',
        detail: 'rutube.ru: ' + (error.message || error) + ' · записей: ' + items().length,
        ms: Math.round(util.now() - started)
      })
    })
  })
}

function destroy() {
  state.items = null

  return Promise.resolve(true)
}

function catalogState() {
  var all = items()
  var movies = 0
  var episodes = 0

  for (var i = 0; i < all.length; i++) {
    if (all[i].type === 'serial') episodes++
    else movies++
  }

  return {
    updated: state.updated || (BUNDLED && BUNDLED.updated) || '',
    count: all.length,
    movies: movies,
    episodes: episodes,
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
  indexSearch: indexSearch,
  liveSearch: liveSearch,
  liveConfigured: liveConfigured,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  itemFromUrl: itemFromUrl,
  catalogState: catalogState,
  load: load
}

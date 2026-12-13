/**
 * TVSMART Online - RUTUBE live search primitives.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * RUTUBE publishes a real public search API (`/api/search/video/`) that returns
 * full-length films with real `duration`, `author`, `is_official` and stable
 * 32-hex ids. That API is the only dynamic discovery interface RUTUBE offers,
 * and this module is the single place that builds the request, filters the
 * answer and ranks it. The provider and the index builder share it so they
 * never disagree about what a RUTUBE result means.
 *
 * TRANSPORT
 * ---------
 * `rutube.ru/api/...` sends no `Access-Control-Allow-Origin` for a foreign
 * origin, so a browser page cannot read it with fetch/XHR. TVSMART therefore
 * asks Lampa.Reguest.native: on Android the request is made by the TV shell's
 * native HTTP client and CORS does not apply. Node tools call the same official
 * URL directly. No server, proxy or relay belongs to this project.
 *
 * A failed request is returned honestly with `code: 'cors'` or `network`, so
 * the UI can offer the official search page instead of an empty list.
 *
 * NOTHING HERE IS A CATALOG. It is a per-query request; results are not stored
 * as a static data file and are never limited to rutube-index.json.
 *
 * ES5 on purpose: bundled into online.js for old TV browsers and also required
 * by the Node build tools.
 */
'use strict'

var rutubeTitle = require('./rutube-title')

var API_ORIGIN = 'https://rutube.ru'
var API_PATH = '/api/search/video/'

// A full-length film. 50 minutes is the same gate the index builder uses, so a
// 52-minute film is kept while trailers and clips are thrown away.
var MIN_MOVIE_SECONDS = 50 * 60

// Words that mark an upload as a trailer/clip/episode rather than the film.
// They are checked on the normalised title, never on the author.
var NOISE = /(^|[\s(])(трейлер|trailer|тизер|teaser|обзор|реакция|нарезка|лучшие моменты|фрагмент|отрывок|интервью|премьера|анонс|shorts|клип|серия|сезон|сериал|сериях|серий)([\s).,!|/]|$)/i

/* ------------------------------------------------------------------ */
/* Request                                                            */
/* ------------------------------------------------------------------ */

/**
 * The official search URL for one query.
 *
 * @param {string} query free text (title, optionally with year)
 * @param {object} options {limit, page}
 * @returns {string}
 */
function apiUrl(query, options) {
  options = options || {}

  var limit = Math.max(1, Math.min(50, Number(options.limit) || 50))
  var page = Math.max(1, Number(options.page) || 1)

  return API_ORIGIN + API_PATH +
    '?query=' + encodeURIComponent(String(query || '')) +
    '&limit=' + limit +
    '&page=' + page +
    '&content_type=video' +
    '&format=json'
}

/**
 * Turn the official URL into a request the current environment can read.
 *
 * A `base` may be:
 *   - empty                      -> the official URL (works only without CORS,
 *                                   e.g. Node or a non-enforcing WebView);
 *   - contains "{url}"           -> placeholder for the encoded official URL;
 *   - contains "{query}"         -> path-mirroring proxy, placeholders
 *                                   {query}/{page}/{limit} are filled in;
 *   - ends with "=" or "?url="   -> the official URL is appended encoded
 *                                   (allorigins / worker style);
 *   - anything else              -> "?url=<encoded>" is appended.
 *
 * The TVSMART runtime does not use `base`: the provider always requests the
 * official URL through Lampa.Reguest.native. Kept for the Node index builder.
 *
 * @param {string} fullUrl official API URL
 * @param {object} options {base, query, page, limit}
 * @returns {string}
 */
function transportUrl(fullUrl, options) {
  options = options || {}

  var base = String(options.base || '').replace(/^\s+|\s+$/g, '')

  if (!base) return fullUrl

  var encoded = encodeURIComponent(fullUrl)

  if (base.indexOf('{url}') > -1) return base.replace(/\{url\}/g, encoded)

  if (base.indexOf('{query}') > -1) {
    return base
      .replace(/\{query\}/g, encodeURIComponent(String(options.query || '')))
      .replace(/\{page\}/g, String(Number(options.page) || 1))
      .replace(/\{limit\}/g, String(Number(options.limit) || 50))
  }

  if (/[?&]url=$/.test(base) || /=$/.test(base)) return base + encoded

  return base + (base.indexOf('?') > -1 ? '&' : '?') + 'url=' + encoded
}

/**
 * Read the JSON out of a relay answer. Public relays wrap the payload
 * differently (`{contents: "<json>"}`, `{data: {...}}`, or raw JSON), so all
 * three shapes are accepted and anything else is rejected instead of guessed.
 *
 * @param {*} body parsed JSON or a raw string
 * @returns {object|null} the RUTUBE payload
 */
function unwrap(body) {
  var value = body

  if (typeof value === 'string') {
    try { value = JSON.parse(value) }
    catch (e) { return null }
  }

  if (!value || typeof value !== 'object') return null

  if (typeof value.results !== 'undefined') return value

  if (typeof value.contents === 'string') return unwrap(value.contents)
  if (value.contents && typeof value.contents === 'object') return unwrap(value.contents)

  if (value.data && typeof value.data === 'object') return unwrap(value.data)

  return null
}

/* ------------------------------------------------------------------ */
/* Filtering                                                          */
/* ------------------------------------------------------------------ */

function isBlocked(video) {
  if (!video || !video.id) return true
  if (video.is_deleted === true) return true
  if (video.is_hidden === true) return true
  if (video.is_paid === true) return true
  if (video.is_locked === true) return true
  if (video.is_adult === true) return true
  if (video.is_audio === true) return true
  if (video.is_livestream === true) return true
  if (video.is_on_air === true) return true

  return false
}

function isNoise(title) {
  return NOISE.test(rutubeTitle.cleanTitle(title))
}

/* ------------------------------------------------------------------ */
/* Ranking                                                            */
/* ------------------------------------------------------------------ */

/**
 * Normalise a title for comparison: lowercase, ё -> е, punctuation to spaces.
 * Duplicates core/util.normalizeTitle without requiring it, so the Node tools
 * can use this module on its own.
 */
function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\u0451/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

/**
 * How well does one search result answer the card?
 *
 * The score is deliberately simple and explainable: an exact title beats a
 * prefix, a prefix beats a substring, a matching year adds, a conflicting year
 * removes enough to push the record below any exact match. Duration only
 * breaks ties between records that already share a title.
 *
 * @param {object} record normalised record
 * @param {object} query  {title, year}
 * @returns {{score:number, reasons:Array<string>}}
 */
function scoreOf(record, query) {
  var reasons = []
  var wanted = normalize(query && (query.title || query.name || query.original_title))
  var names = [normalize(record.title)]

  if (record.original_title) names.push(normalize(record.original_title))

  var score = 0
  var best = ''

  for (var i = 0; i < names.length; i++) {
    var name = names[i]

    if (!name) continue

    if (wanted && name === wanted) {
      score = Math.max(score, 82)
      best = 'exact'
      continue
    }

    if (wanted && name.indexOf(wanted) === 0) {
      score = Math.max(score, 64)
      if (!best) best = 'prefix'
      continue
    }

    if (wanted && name.indexOf(wanted) > -1) {
      score = Math.max(score, 52)
      if (!best) best = 'contains'
    }
  }

  if (best === 'exact') reasons.push('название совпало точно')
  else if (best === 'prefix') reasons.push('название начинается с искомого')
  else if (best === 'contains') reasons.push('название содержит искомое')
  else {
    reasons.push('название отличается от карточки')
    score -= 30
  }

  var wantedYear = parseInt(query && query.year, 10) || 0
  var recordYear = parseInt(record.year, 10) || 0

  if (wantedYear && recordYear) {
    if (wantedYear === recordYear) {
      score += 12
      reasons.push('год совпал (' + recordYear + ')')
    }
    else if (Math.abs(wantedYear - recordYear) === 1) {
      score += 3
      reasons.push('год отличается на 1 (' + recordYear + ')')
    }
    else {
      score -= 40
      reasons.push('год не совпал (' + recordYear + ' вместо ' + wantedYear + ')')
    }
  }

  if (record.official === true) {
    score += 5
    reasons.push('официальная запись')
  }

  // A real feature is roughly 75–210 minutes. A record that barely passes the
  // 50-minute gate is usually a clip, an ASMR loop or a cut-down upload, so it
  // must not outrank the actual film on an identical title.
  if (record.duration < 75 * 60) {
    score -= 14
    reasons.push('короче полнометражного фильма (' + Math.round(record.duration / 60) + ' мин)')
  }
  else if (record.duration > 210 * 60) {
    score -= 4
    reasons.push('длинная запись, возможно сборник')
  }
  else {
    score += 4
  }

  return { score: Math.max(0, Math.min(100, score)), reasons: reasons }
}

/* ------------------------------------------------------------------ */
/* Mapping                                                            */
/* ------------------------------------------------------------------ */

/**
 * One `/api/search/video/` item -> an index-shaped movie record.
 * `null` means "do not offer": the same rules as the index builder.
 *
 * @param {object} video
 * @param {string} origin
 * @returns {object|null}
 */
function toRecord(video, origin) {
  if (isBlocked(video)) return null

  var duration = Number(video.duration) || 0

  if (duration < MIN_MOVIE_SECONDS) return null

  var rawTitle = rutubeTitle.cleanTitle(video.title)

  if (!rawTitle || isNoise(rawTitle)) return null

  var parsed = rutubeTitle.parse(rawTitle)
  var title = parsed.title || rawTitle
  var author = video.author && video.author.name ? rutubeTitle.cleanTitle(video.author.name) : ''

  return {
    id: String(video.id),
    title: title,
    original_title: parsed.original_title || '',
    year: parsed.year || 0,
    duration: Math.round(duration),
    type: 'movie',
    season: 0,
    episode: 0,
    compilation: parsed.is_compilation === true,
    official: video.is_official === true,
    author: author,
    poster: video.thumbnail_url || '',
    page_url: 'https://rutube.ru/video/' + video.id + '/',
    embed_url: 'https://rutube.ru/play/embed/' + video.id,
    origin: origin || 'live'
  }
}

/**
 * Public payload -> ranked, de-duplicated movie records.
 * No cap: every publishable result is returned (the API page size is the only
 * bound), so the list is never restricted to rutube-index.json.
 *
 * @param {object} payload RUTUBE search answer
 * @param {object} query   {title, year}
 * @returns {Array<object>}
 */
function records(payload, query) {
  var list = payload && payload.results
  var out = []
  var seen = {}

  if (!list || !list.length) return out

  for (var i = 0; i < list.length; i++) {
    var record = toRecord(list[i], 'live')

    if (!record) continue
    if (seen[record.id]) continue

    seen[record.id] = true

    var verdict = scoreOf(record, query)

    record.match = {
      score: verdict.score,
      method: 'rutube-live',
      reasons: verdict.reasons
    }

    out.push(record)
  }

  out.sort(function (a, b) {
    if (b.match.score !== a.match.score) return b.match.score - a.match.score
    if (a.official !== b.official) return a.official ? -1 : 1

    return Math.abs(110 * 60 - a.duration) - Math.abs(110 * 60 - b.duration)
  })

  return out
}

module.exports = {
  API_ORIGIN: API_ORIGIN,
  API_PATH: API_PATH,
  MIN_MOVIE_SECONDS: MIN_MOVIE_SECONDS,
  apiUrl: apiUrl,
  transportUrl: transportUrl,
  unwrap: unwrap,
  isBlocked: isBlocked,
  isNoise: isNoise,
  normalize: normalize,
  scoreOf: scoreOf,
  toRecord: toRecord,
  records: records
}

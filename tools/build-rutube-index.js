#!/usr/bin/env node
/**
 * TVSMART - RUTUBE index builder (build-time, Node only).
 *
 * WHY THIS EXISTS
 * ---------------
 * RUTUBE has a real public search API (`/api/search/video/`) and a real public
 * video API (`/api/video/<id>/`). Tested from this repository on 2026-12-13:
 *
 *   - search returns real full-length films, e.g. "Бриллиантовая рука"
 *     (5973 s, official Mosfilm channel);
 *   - `/api/video/<id>/` returns real `duration`, `author`, `season`,
 *     `episode`, `is_official`, `is_paid`, `is_hidden`, `embed_url`;
 *   - the official embed `https://rutube.ru/play/embed/<id>` actually plays
 *     in Chromium (video readyState 4, seeking works).
 *
 * BUT neither endpoint sends `Access-Control-Allow-Origin`. A Lampa plugin
 * installed from GitHub Pages runs in a browser page, so at RUNTIME it cannot
 * call these endpoints: the request is blocked by CORS before the response is
 * readable. Node has no CORS, so the same calls work from this build tool.
 *
 * Therefore the honest architecture is:
 *
 *   build time (Node, this file)  ->  data/sources/rutube-index.json (static)
 *   runtime  (browser, plugin)    ->  fetch the static JSON from GitHub Pages
 *
 * GitHub Pages serves JSON with `Access-Control-Allow-Origin: *` (verified), so
 * the plugin can read the index. The index contains only metadata and stable
 * public IDs; playback always happens in RUTUBE's own official iframe.
 *
 * WHAT IT DOES NOT DO
 * -------------------
 *   - it does not scrape HTML, steal tokens, bypass geo/DRM/paywalls;
 *   - it does not download or re-host video;
 *   - it does not publish a record whose real duration/official flag is not
 *     confirmed by `/api/video/<id>/`.
 *
 * USAGE
 * -----
 *   node tools/build-rutube-index.js                # full build
 *   node tools/build-rutube-index.js --offline      # keep previous index
 *   node tools/build-rutube-index.js --query "Кухня"
 *   node tools/build-rutube-index.js --limit 80
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const INDEX_FILE = path.join(ROOT, 'data', 'sources', 'rutube-index.json')
const REPORT_FILE = path.join(ROOT, 'data', 'reports', 'rutube-index.json')
const SEEDS_FILE = path.join(ROOT, 'data', 'sources', 'rutube-seeds.json')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

// A film must run at least this long to be offered as a full-length movie.
// 50 minutes is deliberately below the 55-minute catalog gate so a genuine
// 52-minute film is not lost, while trailers/clips are excluded.
const MIN_MOVIE_SECONDS = 50 * 60

// A serial episode of a Russian TV series is typically 20..60 minutes.
const MIN_EPISODE_SECONDS = 15 * 60
const MAX_EPISODE_SECONDS = 75 * 60

const OFFLINE = process.argv.indexOf('--offline') > -1

function argOf(name, fallback) {
  const index = process.argv.indexOf('--' + name)

  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

function request(url, options) {
  options = options || {}

  return new Promise(function (resolve) {
    let settled = false

    function done(value) {
      if (settled) return
      settled = true
      resolve(value)
    }

    const req = https.request(url, {
      method: 'GET',
      headers: {
        'User-Agent': UA,
        'Accept': 'application/json',
        'Accept-Language': 'ru-RU,ru;q=0.9',
        'Referer': 'https://rutube.ru/'
      }
    }, function (response) {
      let body = ''

      response.setEncoding('utf8')
      response.on('data', function (chunk) { body += chunk })
      response.on('end', function () {
        done({ status: response.statusCode || 0, body: body, headers: response.headers })
      })
    })

    req.on('error', function (error) { done({ status: 0, body: '', error: error.message }) })

    req.setTimeout(options.timeout || 20000, function () {
      req.destroy()
      done({ status: 0, body: '', error: 'timeout' })
    })

    req.end()
  })
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

async function json(url) {
  const response = await request(url)

  if (response.status !== 200) {
    return { ok: false, status: response.status, error: response.error || ('HTTP ' + response.status) }
  }

  try {
    return { ok: true, data: JSON.parse(response.body) }
  }
  catch (error) {
    return { ok: false, status: response.status, error: 'JSON: ' + error.message }
  }
}

function searchUrl(query, page, perPage) {
  return rutubeSearch.apiUrl(query, { limit: perPage, page: page })
}

function videoUrl(id) {
  return 'https://rutube.ru/api/video/' + encodeURIComponent(id) + '/'
}

// Title/year/season parsing lives in the shared module so the browser provider
// and this Node builder never disagree about what a RUTUBE title means.
const rutubeTitle = require(path.join(ROOT, 'src', 'online', 'core', 'rutube-title.js'))

// The request shape, the filters and the record mapping are shared with the
// runtime provider (core/rutube-search.js), so a live search and a rebuilt
// index describe a RUTUBE result in exactly the same way.
const rutubeSearch = require(path.join(ROOT, 'src', 'online', 'core', 'rutube-search.js'))

function yearOf(text) {
  return rutubeTitle.parse(text).year || 0
}


/**
 * Normalise one `/api/video/<id>/` record into the index shape.
 *
 * `null` means "do not publish": missing id, deleted, hidden, paid or a video
 * that is not actually a video (live/audio). A record is never guessed.
 */
function toRecord(video, origin) {
  if (!video || !video.id) return null
  if (video.is_deleted === true) return null
  if (video.is_hidden === true) return null
  if (video.is_audio === true) return null
  if (video.is_paid === true) return null
  if (video.is_livestream === true || video.is_on_air === true) return null
  if (video.is_adult === true) return null

  const duration = Number(video.duration) || 0

  if (!duration) return null

  const rawTitle = rutubeTitle.cleanTitle(video.title)
  const parsed = rutubeTitle.parse(rawTitle)
  const author = video.author && video.author.name ? rutubeTitle.cleanTitle(video.author.name) : ''

  const title = parsed.title || rawTitle

  // RUTUBE publishes real season/episode numbers for serials. They are used
  // only when both are positive integers; a "0" is not episode zero. When the
  // API has no numbers, a confident title marker ("1 сезон, 2 серия") is used.
  const apiSeason = Number(video.season) > 0 ? Number(video.season) : 0
  const apiEpisode = Number(video.episode) > 0 ? Number(video.episode) : 0
  const season = apiSeason || parsed.season || 0
  const episode = apiEpisode || parsed.episode || 0
  const isSerial = season > 0 && episode > 0

  const minSeconds = isSerial ? MIN_EPISODE_SECONDS : MIN_MOVIE_SECONDS

  if (duration < minSeconds) return null
  if (isSerial && duration > MAX_EPISODE_SECONDS) return null

  // A compilation record holds several episodes; it is kept as a film-like
  // record but flagged, never split without timecodes.
  const record = {
    id: String(video.id),
    title: title,
    original_title: parsed.original_title || '',
    year: parsed.year || yearOf(title),
    duration: Math.round(duration),
    type: isSerial ? 'serial' : 'movie',
    season: season,
    episode: episode,
    compilation: parsed.is_compilation === true,
    official: video.is_official === true,
    author: author,
    // RUTUBE's own thumbnail host; used only as a hint, never downloaded.
    poster: video.thumbnail_url || '',
    page_url: 'https://rutube.ru/video/' + video.id + '/',
    embed_url: 'https://rutube.ru/play/embed/' + video.id,
    origin: origin || 'search'
  }

  // A serial record is grouped by author + title without the episode suffix.
  if (isSerial) record.series_title = rutubeTitle.seriesTitle(title)

  return record
}

/**
 * "Кухня, 1 сезон, 2 серия" -> "Кухня"
 * "Отель Элеон, 1 сезон, 1 серия | START" -> "Отель Элеон"
 */
function seriesTitleOf(title) {
  return String(title || '')
    .replace(/\s*[,|]\s*\d{1,2}\s*сезон.*$/i, '')
    .replace(/\s*[,|]\s*S\d{1,2}E\d{1,3}.*$/i, '')
    .replace(/\s*[,|]\s*\d{1,2}\s*[xх]\s*\d{1,3}.*$/i, '')
    .replace(/\s*\|.*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

async function fetchVideo(id) {
  const result = await json(videoUrl(id))

  if (!result.ok) return { ok: false, error: result.error }

  return { ok: true, video: result.data }
}

/**
 * Determine whether the search result is worth a detail request.
 * The search record itself already carries duration/author, so the detail
 * request is only spent on plausible candidates.
 */
function candidateFromSearch(item) {
  if (!item || !item.id) return null
  if (item.is_deleted === true) return null
  if (item.is_hidden === true) return null
  if (item.is_audio === true) return null
  if (item.is_paid === true) return null
  if (item.is_adult === true) return null

  const duration = Number(item.duration) || 0

  if (duration < MIN_EPISODE_SECONDS) return null

  return item
}

async function build(seeds, options) {
  const seen = {}
  const records = []
  const rejected = []
  const detailCache = {}
  const perPage = Number(options.perPage) || 20
  const pages = Number(options.pages) || 2

  for (const seed of seeds) {
    for (let page = 1; page <= pages; page++) {
      const search = await json(searchUrl(seed, page, perPage))

      if (!search.ok) {
        rejected.push({ seed: seed, page: page, reason: 'search: ' + search.error })
        break
      }

      const results = (search.data && search.data.results) || []

      if (!results.length) break

      for (const raw of results) {
        const candidate = candidateFromSearch(raw)

        if (!candidate) {
          rejected.push({ seed: seed, id: raw && raw.id, reason: 'search filters' })
          continue
        }

        if (seen[candidate.id]) continue

        seen[candidate.id] = true

        // Re-use the search payload when it already has everything, but only
        // publish after the detail endpoint confirms the record.
        let detail = detailCache[candidate.id]

        if (!detail) {
          await sleep(options.delay || 120)
          const fetched = await fetchVideo(candidate.id)

          if (!fetched.ok) {
            rejected.push({ seed: seed, id: candidate.id, reason: 'detail: ' + fetched.error })
            continue
          }

          detail = fetched.video
          detailCache[candidate.id] = detail
        }

        const record = toRecord(detail, seed)

        if (!record) {
          rejected.push({ seed: seed, id: candidate.id, reason: 'not publishable (duration/flags)' })
          continue
        }

        records.push(record)
      }

      await sleep(options.delay || 120)
    }
  }

  return { records: records, rejected: rejected }
}

function groupSerials(records) {
  // Keep films and serials in one array: the provider groups episodes at
  // runtime by `series_title`, so a new episode published later is picked up
  // by simply rebuilding the index.
  return records.slice().sort(function (a, b) {
    if (a.type !== b.type) return a.type === 'movie' ? -1 : 1

    if (a.type === 'serial') {
      const bySeries = String(a.series_title).localeCompare(String(b.series_title), 'ru')

      if (bySeries !== 0) return bySeries
      if (a.season !== b.season) return a.season - b.season

      return a.episode - b.episode
    }

    return String(a.title).localeCompare(String(b.title), 'ru')
  })
}

async function main() {
  if (OFFLINE) {
    console.log('RUTUBE index: offline mode, nothing changed')
    return
  }

  const seedsConfig = JSON.parse(fs.readFileSync(SEEDS_FILE, 'utf8'))
  const seedList = argOf('query') ? [argOf('query')] : (seedsConfig.queries || [])
  const limit = Number(argOf('limit', '0')) || 0

  if (!seedList.length) {
    console.error('No seed queries: check data/sources/rutube-seeds.json')
    process.exit(2)
  }

  console.log('RUTUBE index: ' + seedList.length + ' queries, ' + (argOf('pages', '2')) + ' pages each')

  const built = await build(seedList, {
    perPage: Number(argOf('perPage', '20')),
    pages: Number(argOf('pages', '2')),
    delay: Number(argOf('delay', '120'))
  })

  let records = groupSerials(built.records)

  if (limit > 0 && records.length > limit) records = records.slice(0, limit)

  const movies = records.filter(function (item) { return item.type === 'movie' })
  const episodes = records.filter(function (item) { return item.type === 'serial' })
  const series = {}

  episodes.forEach(function (item) { series[item.series_title] = true })

  const index = {
    schema: 1,
    note: 'Индекс RUTUBE, собранный tools/build-rutube-index.js из официального публичного API ' +
      'rutube.ru/api. Содержит только метаданные и публичные ID; видео воспроизводится в официальном ' +
      'встроенном плеере RUTUBE. API не отдаёт CORS-заголовки, поэтому вызовы выполняются на этапе сборки, ' +
      'а плагин читает этот статический файл с GitHub Pages.',
    provider: 'rutube',
    updated: new Date().toISOString().slice(0, 10),
    built_at: new Date().toISOString(),
    counts: {
      total: records.length,
      movies: movies.length,
      episodes: episodes.length,
      series: Object.keys(series).length
    },
    items: records
  }

  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true })
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 2) + '\n', 'utf8')

  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true })
  fs.writeFileSync(REPORT_FILE, JSON.stringify({
    at: new Date().toISOString(),
    queries: seedList,
    counts: index.counts,
    rejected: built.rejected.slice(0, 400)
  }, null, 2) + '\n', 'utf8')

  console.log('RUTUBE index: ' + records.length + ' records (' + movies.length + ' films, ' +
    episodes.length + ' episodes, ' + Object.keys(series).length + ' series)')
  console.log('  -> ' + path.relative(ROOT, INDEX_FILE))
  console.log('  -> ' + path.relative(ROOT, REPORT_FILE))
}

main().catch(function (error) {
  console.error('RUTUBE index build failed: ' + (error && error.message ? error.message : error))
  process.exit(1)
})

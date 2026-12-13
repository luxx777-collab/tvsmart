#!/usr/bin/env node
/**
 * TVSMART - VK Видео index builder (build-time, Node only).
 *
 * WHY BUILD-TIME
 * --------------
 * Verified on 2026-12-13:
 *
 *  - VK's anonymous token endpoint (login.vk.com/?act=get_anonym_token) and the
 *    API (api.vk.com/method/...) send NO Access-Control-Allow-Origin, so a
 *    Lampa plugin in a browser page cannot call them (a real Chromium fetch
 *    fails with "TypeError: Failed to fetch").
 *  - With an anonymous token, `video.get` for a public group returns real
 *    films with `files.mp4_2160 … mp4_144`, `files.hls` and a `player` embed
 *    URL. The MP4 URL answered HTTP 206 (video/mp4), and the embed played the
 *    full film in Chromium (duration 5659 s, 1280×720, seek works).
 *  - The token is anonymous (no user login) and grants only video_anonymous.
 *
 * So the honest design is the same as RUTUBE: harvest at build time with the
 * anonymous token, publish metadata + public embed coordinates as static JSON
 * on GitHub Pages, and play in VK's official embed.
 *
 * Temporary MP4 URLs are NEVER written to the published index: they carry a
 * short-lived signature and would be stale by the time a user opens a card.
 * Only the stable (owner_id, id, hash) triple and the metadata are published.
 *
 * WHAT IT DOES NOT DO
 * -------------------
 *  - it does not use a personal access token, a user's login or a stolen
 *    client secret beyond VK's own public web-client id used for anonymous
 *    access;
 *  - it does not bypass geo, DRM, paywalls, age gates or private records;
 *  - it does not re-host video.
 *
 * USAGE
 * -----
 *   node tools/build-vk-index.js                 # default groups
 *   node tools/build-vk-index.js --group mosfilm_official
 *   node tools/build-vk-index.js --offline       # keep the previous index
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const INDEX_FILE = path.join(ROOT, 'data', 'sources', 'vk-index.json')
const REPORT_FILE = path.join(ROOT, 'data', 'reports', 'vk-index.json')

const vkApi = require(path.join(ROOT, 'src', 'online', 'core', 'vk-api.js'))
const rutubeTitle = require(path.join(ROOT, 'src', 'online', 'core', 'rutube-title.js'))

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

// 50 minutes: a genuine short feature still passes, a trailer does not.
const MIN_MOVIE_SECONDS = 50 * 60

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

    const u = new URL(url)

    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: options.method || 'GET',
      headers: Object.assign({
        'User-Agent': UA,
        'Accept': 'application/json, text/javascript, */*',
        'Accept-Language': 'ru-RU,ru;q=0.9',
        'Origin': 'https://vk.com',
        'Referer': 'https://vk.com/'
      }, options.headers || {})
    }, function (response) {
      let body = ''

      response.setEncoding('utf8')
      response.on('data', function (chunk) { body += chunk })
      response.on('end', function () {
        done({ status: response.statusCode || 0, body: body })
      })
    })

    req.on('error', function (error) { done({ status: 0, body: '', error: error.message }) })

    req.setTimeout(options.timeout || 20000, function () {
      req.destroy()
      done({ status: 0, body: '', error: 'timeout' })
    })

    if (options.body) req.write(options.body)

    req.end()
  })
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

/**
 * Obtain VK's anonymous token.
 *
 * This uses VK's own public web-client application id (the same one VK's
 * vkvideo web page uses for anonymous browsing). It is not a user credential
 * and no user account is involved. The token lives only for this process.
 */
async function anonymToken() {
  const body = [
    'client_secret=o557NLIkAErNhakXrQ7A',
    'client_id=6287487',
    'scopes=audio_anonymous%2Cvideo_anonymous%2Cphotos_anonymous%2Cprofile_anonymous',
    'isApiOauthAnonymEnabled=false',
    'version=1',
    'app_id=6287487'
  ].join('&')

  const response = await request('https://login.vk.com/?act=get_anonym_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body
  })

  if (response.status !== 200) {
    return { ok: false, error: 'token HTTP ' + (response.status || response.error) }
  }

  let parsed

  try { parsed = JSON.parse(response.body) }
  catch (error) { return { ok: false, error: 'token JSON: ' + error.message } }

  const token = parsed && parsed.data && parsed.data.access_token

  if (!token) return { ok: false, error: 'token response has no access_token' }

  return { ok: true, token: token }
}

async function api(method, params, token) {
  const query = ['access_token=' + encodeURIComponent(token), 'v=5.199']

  for (const key of Object.keys(params || {})) {
    if (params[key] === null || typeof params[key] === 'undefined') continue
    query.push(encodeURIComponent(key) + '=' + encodeURIComponent(params[key]))
  }

  const response = await request('https://api.vk.com/method/' + method + '?' + query.join('&'))

  if (response.status !== 200) return { ok: false, error: 'HTTP ' + (response.status || response.error) }

  let parsed

  try { parsed = JSON.parse(response.body) }
  catch (error) { return { ok: false, error: 'JSON: ' + error.message } }

  if (parsed.error) {
    return { ok: false, error: 'VK ' + method + ': ' + parsed.error.error_msg, code: parsed.error.error_code }
  }

  return { ok: true, data: parsed.response }
}

/**
 * Normalise one VK video into a published record.
 *
 * Temporary file URLs are deliberately dropped: the index stores only stable
 * coordinates. The player is the official embed, which needs (owner_id, id,
 * hash).
 */
function toRecord(video, group) {
  if (!video || !video.id || !video.owner_id) return null
  if (!vkApi.playable(video)) return null

  const duration = Number(video.duration) || 0

  if (duration < MIN_MOVIE_SECONDS) return null

  const rawTitle = rutubeTitle.cleanTitle(video.title)
  const parsed = rutubeTitle.parse(rawTitle)

  // VK's `player` URL already carries the public access hash. Extract it so the
  // published embed URL does not depend on the temporary player string.
  let hash = ''

  if (typeof video.player === 'string') {
    const match = video.player.match(/[?&]hash=([a-f0-9]+)/i)
    if (match) hash = match[1]
  }

  // Height is the maximum real file height, used only as a hint.
  const files = vkApi.filesOf(video.files)
  let height = 0

  for (const file of files) {
    if (file.height > height) height = file.height
  }

  return {
    owner_id: String(video.owner_id),
    id: String(video.id),
    hash: hash,
    title: parsed.title || rawTitle,
    original_title: parsed.original_title || '',
    year: parsed.year || 0,
    duration: Math.round(duration),
    type: 'movie',
    height: height,
    official: !!(group && group.official),
    author: (group && group.name) || '',
    group: (group && group.screen_name) || '',
    // VK's own thumbnail; used only as a hint.
    poster: (video.image && video.image.length ? video.image[video.image.length - 1].url : '') || '',
    page_url: vkApi.pageUrl(video.owner_id, video.id),
    embed_url: vkApi.embedUrl(video.owner_id, video.id, hash)
  }
}

const DEFAULT_GROUPS = [
  { screen_name: 'mosfilm_official', name: 'Мосфильм', official: true },
  { screen_name: 'lenfilm', name: 'Ленфильм', official: true },
  { screen_name: 'souzmultfilm', name: 'Союзмультфильм', official: true },
  { screen_name: 'gorkyfilm', name: 'Киностудия им. Горького', official: true }
]

async function main() {
  if (OFFLINE) {
    console.log('VK index: offline mode, nothing changed')
    return
  }

  const report = { at: new Date().toISOString(), groups: [], rejected: [] }

  const tokenResult = await anonymToken()

  if (!tokenResult.ok) {
    console.error('VK index: no anonymous token — ' + tokenResult.error)

    // If a previous index exists, leave it in place: an empty overwrite would
    // silently wipe working data.
    if (fs.existsSync(INDEX_FILE)) {
      console.error('VK index: previous index kept at ' + path.relative(ROOT, INDEX_FILE))
    }

    fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true })
    fs.writeFileSync(REPORT_FILE, JSON.stringify(Object.assign(report, { error: tokenResult.error }), null, 2) + '\n', 'utf8')
    process.exit(1)
  }

  const token = tokenResult.token
  const requested = argOf('group') ? [{ screen_name: argOf('group'), name: argOf('group'), official: false }] : DEFAULT_GROUPS
  const records = []
  const seen = {}

  for (const group of requested) {
    const entry = { screen_name: group.screen_name, resolved: null, videos: 0, accepted: 0, error: '' }

    const resolved = await api('utils.resolveScreenName', { screen_name: group.screen_name }, token)

    if (!resolved.ok || !resolved.data || !resolved.data.object_id) {
      entry.error = (resolved.error || 'not resolved')
      report.groups.push(entry)
      report.rejected.push({ group: group.screen_name, reason: entry.error })
      continue
    }

    entry.resolved = { type: resolved.data.type, object_id: resolved.data.object_id }

    // Groups are addressed with a negative owner id in video.get.
    const ownerId = resolved.data.type === 'group' ? -Math.abs(resolved.data.object_id) : resolved.data.object_id
    let offset = 0
    const count = 100

    while (offset < 1000) {
      const page = await api('video.get', { owner_id: ownerId, count: count, offset: offset }, token)

      if (!page.ok) {
        entry.error = page.error
        report.rejected.push({ group: group.screen_name, offset: offset, reason: page.error })
        break
      }

      const items = (page.data && page.data.items) || []

      entry.videos += items.length

      for (const video of items) {
        if (!vkApi.playable(video)) {
          report.rejected.push({ group: group.screen_name, id: video && video.id, reason: 'not playable' })
          continue
        }

        const key = video.owner_id + '_' + video.id

        if (seen[key]) continue

        const record = toRecord(video, { screen_name: group.screen_name, name: group.name, official: group.official })

        if (!record) {
          report.rejected.push({ group: group.screen_name, id: video.id, reason: 'short/non-film' })
          continue
        }

        seen[key] = true
        entry.accepted++
        records.push(record)
      }

      if (items.length < count) break

      offset += count
      await sleep(200)
    }

    report.groups.push(entry)
    await sleep(300)
  }

  records.sort(function (a, b) {
    return String(a.title).localeCompare(String(b.title), 'ru')
  })

  const index = {
    schema: 1,
    note: 'Индекс VK Видео, собранный tools/build-vk-index.js из публичного API VK с анонимным ' +
      'токеном. Содержит только метаданные и публичные координаты записи (owner_id, id, hash); ' +
      'временные MP4/HLS-адреса не публикуются. Просмотр — в официальном встроенном плеере VK.',
    provider: 'vk',
    updated: new Date().toISOString().slice(0, 10),
    built_at: new Date().toISOString(),
    counts: { total: records.length, groups: report.groups.length },
    items: records
  }

  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true })
  fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 2) + '\n', 'utf8')

  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true })
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log('VK index: ' + records.length + ' records from ' + report.groups.length + ' groups')
  console.log('  -> ' + path.relative(ROOT, INDEX_FILE))
}

main().catch(function (error) {
  console.error('VK index build failed: ' + (error && error.message ? error.message : error))
  process.exit(1)
})

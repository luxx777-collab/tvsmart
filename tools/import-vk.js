#!/usr/bin/env node
/**
 * TVSMART - VK importer.
 *
 * VK's official methods (video.get, video.getAlbums, video.search, wall.get,
 * utils.resolveScreenName) require an access token. TVSMART never ships a
 * token and never uses someone else's application credentials, so this tool:
 *
 *   - without a token: prints exactly what is blocked and exits 0 (a missing
 *     token is a documented blocker, not a crash);
 *   - with VKSMART/ TVSMART_VK_TOKEN in the environment: performs a real
 *     import for groups whose rights_status is "confirmed", paginates,
 *     extracts wall video attachments, deduplicates by owner_id_video_id,
 *     filters trailers/shorts/live/restricted items, and writes a report.
 *
 * Nothing is written to data/catalog.json: VK catalog entries are only added
 * once a group's rights are confirmed, which is a human decision recorded in
 * data/sources/vk-groups.json.
 *
 * Usage:
 *   node tools/import-vk.js                 # report what is blocked/enabled
 *   TVSMART_VK_TOKEN=... node tools/import-vk.js
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const GROUPS_FILE = path.join(ROOT, 'data', 'sources', 'vk-groups.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'vk.json')
const OUTPUT = path.join(ROOT, 'data', 'sources', 'vk-imported.json')

const TOKEN = process.env.TVSMART_VK_TOKEN || process.env.VK_TOKEN || ''
const API_VERSION = '5.199'

const TRAILER = /трейлер|trailer|тизер|teaser|отрывок|фрагмент|обзор|реакц|реклам|promo|clip|нарезк|лучшие момент/i

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'tvsmart-import/1.2' } }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('invalid JSON')) }
      })
    }).on('error', reject)
  })
}

async function call(method, params) {
  const query = Object.assign({}, params, {
    access_token: TOKEN,
    v: API_VERSION
  })

  const encoded = Object.keys(query)
    .filter(key => query[key] !== null && typeof query[key] !== 'undefined')
    .map(key => encodeURIComponent(key) + '=' + encodeURIComponent(query[key]))
    .join('&')

  const data = await getJson('https://api.vk.com/method/' + method + '?' + encoded)

  if (data.error) {
    const error = new Error(method + ': ' + data.error.error_msg)
    error.code = data.error.error_code
    throw error
  }

  return data.response
}

function isFullLength(video, minDuration) {
  const duration = Number(video.duration) || 0

  return duration >= (minDuration || 3600)
}

function isRejected(video, minDuration) {
  const title = String(video.title || '')

  if (video.live) return 'прямая трансляция'
  if (video.processing) return 'в обработке'
  if (video.is_private) return 'приватная'
  if (video.content_restricted) return 'ограниченный доступ'
  if (video.type === 'short_video' || video.type === 'clip') return 'короткий клип'
  if (TRAILER.test(title)) return 'трейлер/обзор'
  if (!isFullLength(video, minDuration)) return 'короче ' + Math.round((minDuration || 3600) / 60) + ' мин'

  return ''
}

function describe(video) {
  return {
    owner_id: video.owner_id,
    video_id: video.id,
    title: video.title,
    duration: video.duration,
    description: String(video.description || '').slice(0, 400),
    image: video.image && video.image.length ? video.image[video.image.length - 1].url : '',
    player: video.player || '',
    files: video.files ? Object.keys(video.files) : [],
    live: !!video.live,
    processing: !!video.processing,
    is_private: !!video.is_private,
    content_restricted: !!video.content_restricted,
    added: video.adding_date || 0,
    views: video.views || 0
  }
}

async function groupVideos(group) {
  const result = {
    group: group.id,
    screen_name: group.screen_name,
    included: [],
    excluded: [],
    errors: []
  }

  const minDuration = Number(group.min_duration) || 3600

  if (!group.group_id) {
    result.errors.push('group_id не подтверждён: сначала utils.resolveScreenName')
    return result
  }

  let offset = 0
  const count = 100
  const seen = new Set()

  for (let page = 0; page < 20; page++) {
    let response

    try {
      response = await call('video.get', { owner_id: group.group_id, count: count, offset: offset })
    } catch (error) {
      result.errors.push('video.get offset=' + offset + ': ' + error.message)
      break
    }

    const items = (response && response.items) || []

    if (!items.length) break

    for (const video of items) {
      const key = video.owner_id + '_' + video.id

      if (seen.has(key)) continue
      seen.add(key)

      const reason = isRejected(video, minDuration)

      if (reason) result.excluded.push({ owner_id: video.owner_id, video_id: video.id, title: video.title, reason: reason })
      else result.included.push(describe(video))
    }

    offset += count

    if (offset >= (response.count || 0)) break
  }

  return result
}

async function wallVideos(group) {
  const result = { group: group.id, included: [], errors: [] }

  if (!group.group_id) {
    result.errors.push('group_id не подтверждён')
    return result
  }

  let offset = 0
  const seen = new Set()

  for (let page = 0; page < 10; page++) {
    let response

    try {
      response = await call('wall.get', { owner_id: group.group_id, count: 100, offset: offset })
    } catch (error) {
      result.errors.push('wall.get: ' + error.message)
      break
    }

    const items = (response && response.items) || []

    if (!items.length) break

    for (const post of items) {
      const attachments = post.attachments || []

      for (const attachment of attachments) {
        if (attachment.type !== 'video' || !attachment.video) continue

        // A wall attachment belongs to the video's own owner, which may differ
        // from the publishing group. Never overwrite it with the group id.
        const video = attachment.video
        const key = video.owner_id + '_' + video.id

        if (seen.has(key)) continue
        seen.add(key)

        if (isRejected(video, group.min_duration)) continue

        result.included.push(describe(video))
      }
    }

    offset += 100

    if (offset >= (response.count || 0)) break
  }

  return result
}

async function main() {
  const config = JSON.parse(fs.readFileSync(GROUPS_FILE, 'utf8'))
  const report = {
    at: new Date().toISOString(),
    mode: TOKEN ? 'live' : 'blocked',
    apiVersion: API_VERSION,
    groups: [],
    note: TOKEN
      ? 'Импорт выполнен с пользовательским токеном из окружения. Токен не записан в файлы.'
      : 'Токен не задан. Официальные методы VK недоступны: это документированный блокер, а не ошибка TVSMART.'
  }

  if (!TOKEN) {
    console.log('TVSMART VK import')
    console.log('  Статус: требуется пользовательский токен VK (TVSMART_VK_TOKEN).')

    for (const group of config.groups) {
      report.groups.push({
        id: group.id,
        screen_name: group.screen_name,
        enabled: group.enabled,
        rights_status: group.rights_status,
        blocked: group.enabled !== true || group.rights_status !== 'confirmed'
          ? 'группа не разрешена к импорту'
          : 'нужен токен'
      })

      console.log('  ' + group.id + ' (' + group.screen_name + '): ' +
        (group.enabled ? group.rights_status : 'выключена') +
        ' — ' + (group.enabled && group.rights_status === 'confirmed' ? 'нужен токен' : 'не импортируется'))
    }

    fs.mkdirSync(path.dirname(REPORT), { recursive: true })
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

    console.log('\nОтчёт: ' + path.relative(ROOT, REPORT))
    console.log('Рабочий каталог не изменён: без подтверждённых прав и токена импорт не выполняется.')

    return
  }

  const imported = { schema: 1, updated: new Date().toISOString(), groups: [] }

  for (const group of config.groups) {
    if (group.enabled !== true || group.rights_status !== 'confirmed') {
      console.log('skip ' + group.id + ': права не подтверждены')
      report.groups.push({ id: group.id, status: 'skipped', reason: 'rights_status=' + group.rights_status })
      continue
    }

    console.log('import ' + group.id)

    const videos = await groupVideos(group)
    const wall = group.import_wall ? await wallVideos(group) : { included: [], errors: [] }
    const merged = new Map()

    for (const video of videos.included.concat(wall.included)) {
      merged.set(video.owner_id + '_' + video.video_id, video)
    }

    imported.groups.push({
      id: group.id,
      screen_name: group.screen_name,
      videos: Array.from(merged.values())
    })

    report.groups.push({
      id: group.id,
      status: 'imported',
      included: merged.size,
      excluded: videos.excluded.length,
      errors: videos.errors.concat(wall.errors),
      sample: videos.excluded.slice(0, 10)
    })

    console.log('  включено ' + merged.size + ', исключено ' + videos.excluded.length)
  }

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true })
  fs.writeFileSync(OUTPUT, JSON.stringify(imported, null, 2) + '\n', 'utf8')
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log('\nРезультат: ' + path.relative(ROOT, OUTPUT))
  console.log('Отчёт: ' + path.relative(ROOT, REPORT))
  console.log('В data/catalog.json ничего не записано: включение группы — отдельное подтверждённое решение.')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

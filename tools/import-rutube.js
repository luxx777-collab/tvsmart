#!/usr/bin/env node
/**
 * TVSMART - RUTUBE importer.
 *
 * RUTUBE has no public, unauthenticated catalog API that a GitHub Pages
 * plugin may call. This tool therefore does NOT scrape the site. It works in
 * two honest modes:
 *
 *   1. verify  (default)
 *      Reads data/sources/rutube.json, checks that every id parses, and
 *      optionally probes the public page + embed URL over HTTPS. It updates
 *      `checked_at` and writes a report. It never invents films.
 *
 *   2. add <url> [--title "…"] [--year 1968] [--runtime 5600]
 *      Adds one public RUTUBE URL to the curated list, after the id parses.
 *      The record is written with rights_status "pending" and verified false:
 *      a human must confirm the right to embed before it can be promoted.
 *
 * Rules:
 *   - no crawling, no bulk requests;
 *   - no tokens or cookies (there are none to use);
 *   - a failed probe never deletes a working record, only records the error.
 *
 * Usage:
 *   node tools/import-rutube.js
 *   node tools/import-rutube.js --offline
 *   node tools/import-rutube.js add https://rutube.ru/video/<id>/ --title "…" --year 1968 --runtime 5600
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const FILE = path.join(ROOT, 'data', 'sources', 'rutube.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'rutube.json')

const rutubeUrl = require(path.join(ROOT, 'src', 'online', 'core', 'rutube-url.js'))

const OFFLINE = process.argv.indexOf('--offline') > -1

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

function argOf(name, fallback) {
  const index = process.argv.indexOf('--' + name)

  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

function probe(url) {
  return new Promise(resolve => {
    const request = https.request(url, {
      method: 'GET',
      headers: { 'User-Agent': 'tvsmart-import/1.2', Range: 'bytes=0-1023' }
    }, response => {
      response.resume()
      resolve({ url, status: response.statusCode || 0, ok: (response.statusCode || 0) >= 200 && (response.statusCode || 0) < 400 })
    })

    request.on('error', error => resolve({ url, status: 0, ok: false, error: error.message }))
    request.setTimeout(10000, () => {
      request.destroy()
      resolve({ url, status: 0, ok: false, error: 'timeout' })
    })

    request.end()
  })
}

async function verify() {
  const data = read(FILE)
  const results = []

  for (const film of data.films) {
    const valid = rutubeUrl.isVideoId(film.video_id)
    const entry = {
      video_id: film.video_id,
      title: film.title,
      valid_id: valid,
      page: null,
      embed: null
    }

    if (valid && !OFFLINE) {
      entry.page = await probe(rutubeUrl.pageUrl(film.video_id))
      entry.embed = await probe(rutubeUrl.embedUrl(film.video_id))
    }

    if (valid && !OFFLINE && entry.page && entry.page.ok) {
      film.checked_at = new Date().toISOString()
      film.verified = true
    }

    results.push(entry)
  }

  data.updated = new Date().toISOString().slice(0, 10)

  write(FILE, data)
  write(REPORT, {
    at: new Date().toISOString(),
    offline: OFFLINE,
    count: data.films.length,
    results
  })

  console.log('RUTUBE: ' + data.films.length + ' записей проверено' + (OFFLINE ? ' (offline: только id)' : ''))

  for (const entry of results) {
    const status = entry.valid_id ? (OFFLINE ? 'id ok' : (entry.page && entry.page.ok ? 'HTTP ' + entry.page.status : 'нет связи')) : 'НЕВЕРНЫЙ ID'
    console.log('  ' + status + '  ' + entry.video_id + '  ' + entry.title)
  }
}

async function add() {
  const url = process.argv[3]

  if (!url) {
    console.error('Укажите публичный адрес RUTUBE: node tools/import-rutube.js add https://rutube.ru/video/<id>/')
    process.exit(2)
  }

  const parsed = rutubeUrl.parse(url)

  if (!parsed) {
    console.error('Не удалось разобрать адрес RUTUBE. Поддерживается /video/<32 hex>/ или /play/embed/<32 hex>.')
    process.exit(2)
  }

  const data = read(FILE)
  const exists = data.films.find(film => film.video_id === parsed.video_id)

  if (exists) {
    console.log('Запись уже есть: ' + parsed.video_id + ' (' + exists.title + ')')
    return
  }

  data.films.push({
    video_id: parsed.video_id,
    title: argOf('title', 'RUTUBE ' + parsed.video_id),
    original_title: argOf('original-title', ''),
    year: Number(argOf('year', 0)) || 0,
    type: 'movie',
    runtime: Number(argOf('runtime', 0)) || 0,
    author: argOf('author', ''),
    license: argOf('license', ''),
    license_url: argOf('license-url', ''),
    poster: '',
    genres: [],
    description: 'Добавлено вручную. Право на встраивание не подтверждено.',
    verified: false,
    verified_note: '',
    checked_at: '',
    rights_status: 'pending',
    monetization: false,
    enabled: true
  })

  data.updated = new Date().toISOString().slice(0, 10)

  write(FILE, data)

  console.log('Добавлено: ' + parsed.video_id + '. Прежде чем запись станет "подтверждённой", проверьте право на встраивание.')
}

;(async () => {
  try {
    if (process.argv[2] === 'add') await add()
    else await verify()
  }
  catch (error) {
    console.error('Ошибка импорта RUTUBE: ' + (error.message || error))
    process.exit(1)
  }
})()

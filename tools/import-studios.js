#!/usr/bin/env node
/**
 * TVSMART - studio / public page importer.
 *
 * Reads data/sources/studios.json: pages of rights holders and open video
 * catalogs. For each page it extracts *only* machine-readable, published
 * video metadata:
 *
 *   - JSON-LD VideoObject (schema.org): contentUrl, embedUrl, thumbnailUrl,
 *     duration, uploadDate, name, description, genre;
 *   - <video src> and <source src> with an explicit media extension;
 *   - <link rel="alternate" type="application/rss+xml"> / Media RSS.
 *
 * It never guesses a file name, never rewrites an embed URL and never turns a
 * page URL into an MP4. A page that contains no machine-readable video data
 * yields a report line and nothing else.
 *
 * Usage: node tools/import-studios.js [--dry-run] [--json]
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const SOURCES = path.join(ROOT, 'data', 'sources', 'studios.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'studios.json')

const DRY = process.argv.indexOf('--dry-run') > -1
const JSON_OUT = process.argv.indexOf('--json') > -1

const MEDIA_EXT = /\.(mp4|m4v|webm|m3u8|mpd)(\?|$)/i

let cheerio = null

try {
  cheerio = require('cheerio')
} catch (e) {
  cheerio = null
}

function fetch(url, hop) {
  hop = hop || 0

  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: {
        'User-Agent': 'tvsmart-import/1.2 (+https://github.com/luxx777-collab/tvsmart)',
        Accept: 'text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8'
      }
    }, response => {
      const { statusCode, headers } = response

      if (statusCode >= 300 && statusCode < 400 && headers.location && hop < 5) {
        response.resume()
        resolve(fetch(new URL(headers.location, url).toString(), hop + 1))
        return
      }

      if (statusCode !== 200) {
        response.resume()
        reject(new Error('HTTP ' + statusCode + ' for ' + url))
        return
      }

      const type = String(headers['content-type'] || '')
      const chunks = []

      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({
        body: Buffer.concat(chunks).toString('utf8'),
        type: type,
        url: url
      }))
    })

    request.on('error', reject)
    request.setTimeout(25000, () => request.destroy(new Error('timeout ' + url)))
  })
}

function isMedia(url) {
  return MEDIA_EXT.test(String(url || ''))
}

function absolute(base, link) {
  try { return new URL(link, base).toString() } catch (e) { return '' }
}

function isoDurationSeconds(value) {
  const match = String(value || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/)

  if (!match) return 0

  return (parseInt(match[1] || 0, 10) * 86400) +
    (parseInt(match[2] || 0, 10) * 3600) +
    (parseInt(match[3] || 0, 10) * 60) +
    Math.round(parseFloat(match[4] || 0))
}

function jsonLdObjects(html) {
  const objects = []
  const pattern = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match

  while ((match = pattern.exec(html))) {
    let data

    try { data = JSON.parse(match[1].trim()) } catch (e) { continue }

    const list = Array.isArray(data) ? data : (data['@graph'] || [data])

    for (const entry of list) {
      const types = [].concat(entry['@type'] || [])
      const isVideo = types.some(type => /VideoObject|Movie|TVEpisode|TVSeries/i.test(String(type)))

      if (isVideo) objects.push(entry)
    }
  }

  return objects
}

function extractJsonLd(entry, pageUrl) {
  const out = {
    name: String(entry.name || '').slice(0, 300),
    description: String(entry.description || '').slice(0, 1500),
    contentUrl: entry.contentUrl || '',
    embedUrl: entry.embedUrl || '',
    thumbnailUrl: typeof entry.thumbnailUrl === 'string'
      ? entry.thumbnailUrl
      : (Array.isArray(entry.thumbnailUrl) ? entry.thumbnailUrl[0] : (entry.image && (entry.image.url || entry.image)) || ''),
    duration: isoDurationSeconds(entry.duration),
    uploadDate: String(entry.uploadDate || ''),
    genre: [].concat(entry.genre || []).map(value => String(value)),
    pageUrl: pageUrl,
    kind: 'jsonld'
  }

  // Distinguish contentUrl (a file) from embedUrl (a player) from the page.
  out.contentUrl = isMedia(out.contentUrl) ? absolute(pageUrl, out.contentUrl) : ''
  out.embedUrl = out.embedUrl ? absolute(pageUrl, out.embedUrl) : ''

  return out
}

function extractHtml(html, pageUrl) {
  const found = []

  if (!cheerio) return found

  const $ = cheerio.load(html)

  $('video').each((index, element) => {
    const src = $(element).attr('src') || ''

    if (isMedia(src)) {
      found.push({ kind: 'video', contentUrl: absolute(pageUrl, src), pageUrl: pageUrl, name: $(element).attr('title') || '', embedUrl: '', thumbnailUrl: $(element).attr('poster') || '', duration: 0, description: '' })
    }
  })

  $('source').each((index, element) => {
    const src = $(element).attr('src') || ''

    if (isMedia(src)) {
      found.push({ kind: 'source', contentUrl: absolute(pageUrl, src), pageUrl: pageUrl, name: '', embedUrl: '', thumbnailUrl: '', duration: 0, description: '' })
    }
  })

  $('link[rel="alternate"]').each((index, element) => {
    const type = String($(element).attr('type') || '')

    if (/rss|xml/i.test(type)) {
      found.push({ kind: 'rss', feed: absolute(pageUrl, $(element).attr('href') || ''), pageUrl: pageUrl })
    }
  })

  return found
}

async function inspectSource(source) {
  const result = {
    id: source.id,
    name: source.name,
    page: source.url,
    status: 'unknown',
    videos: [],
    feeds: [],
    error: ''
  }

  let page

  try {
    page = await fetch(source.url)
  } catch (error) {
    result.status = 'error'
    result.error = error.message
    return result
  }

  if (/json/i.test(page.type)) {
    // A published public JSON catalog: accept it only if it looks like a list
    // of records with real media URLs.
    let data

    try { data = JSON.parse(page.body) } catch (e) {
      result.status = 'error'
      result.error = 'JSON не разобран'
      return result
    }

    const list = Array.isArray(data) ? data : (data.items || data.videos || [])

    for (const item of list) {
      const url = item.contentUrl || item.url || ''

      if (!isMedia(url)) continue

      result.videos.push({
        kind: 'json',
        name: String(item.name || item.title || '').slice(0, 200),
        contentUrl: absolute(source.url, url),
        pageUrl: source.url,
        duration: parseInt(item.duration, 10) || 0,
        embedUrl: '',
        thumbnailUrl: item.thumbnailUrl || '',
        description: String(item.description || '').slice(0, 500)
      })
    }

    result.status = result.videos.length ? 'ok' : 'no-video'
    return result
  }

  for (const entry of jsonLdObjects(page.body)) {
    const video = extractJsonLd(entry, source.url)

    if (video.contentUrl || video.embedUrl) result.videos.push(video)
  }

  for (const video of extractHtml(page.body, source.url)) {
    if (video.kind === 'rss') result.feeds.push(video.feed)
    else result.videos.push(video)
  }

  result.status = result.videos.length ? 'ok' : 'no-video'

  return result
}

async function main() {
  if (!fs.existsSync(SOURCES)) {
    console.log('Нет data/sources/studios.json: импорт сайтов студий не настроен.')
    return
  }

  const config = JSON.parse(fs.readFileSync(SOURCES, 'utf8'))
  const report = {
    at: new Date().toISOString(),
    cheerio: !!cheerio,
    sources: []
  }

  for (const source of (config.sources || [])) {
    if (source.enabled !== true) {
      report.sources.push({ id: source.id, status: 'disabled', reason: source.note || 'не включён' })
      console.log('skip ' + source.id + ': не включён')
      continue
    }

    process.stdout.write('inspect ' + source.url + ' ... ')

    const result = await inspectSource(source)

    report.sources.push(result)

    console.log(result.status + ' · видео ' + result.videos.length + (result.error ? ' · ' + result.error : ''))

    if (result.feeds.length && !JSON_OUT) {
      for (const feed of result.feeds) console.log('   feed: ' + feed)
    }
  }

  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  if (JSON_OUT) console.log(JSON.stringify(report, null, 2))

  console.log('\nОтчёт: ' + path.relative(ROOT, REPORT))
  console.log(DRY ? 'Dry run: каталог не изменён.' : 'Импорт сайтов не пишет в каталог автоматически: нужна ручная проверка прав.')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

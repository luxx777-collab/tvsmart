#!/usr/bin/env node
/**
 * TVSMART - archive.org importer.
 *
 * Reads data/sources/archives.json, re-verifies every film against the public
 * archive.org metadata endpoint and rebuilds the archive-provider entries of
 * data/catalog.json (schema 2).
 *
 * Safety rules:
 *   - an entry is only published when a real MP4 with a real height exists;
 *   - the declared minimum duration must hold;
 *   - a licence must be present either in metadata or in the curated entry;
 *   - if a film fails verification, the previous catalog entry is kept;
 *   - the write is atomic (temp file + rename) and a report is printed.
 *
 * Usage:
 *   node tools/import-archive.js            # verify + update catalog
 *   node tools/import-archive.js --dry-run  # verify only, print the report
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const SOURCES = path.join(ROOT, 'data', 'sources', 'archives.json')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'archive.json')

const archive = require(path.join(ROOT, 'src', 'online', 'core', 'archive.js'))
const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))

const DRY = process.argv.indexOf('--dry-run') > -1

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'tvsmart-import/1.2 (+https://github.com/luxx777-collab/tvsmart)' } }, response => {
      const { statusCode } = response

      if (statusCode >= 300 && statusCode < 400 && response.headers.location) {
        response.resume()
        resolve(getJson(new URL(response.headers.location, url).toString()))
        return
      }

      if (statusCode !== 200) {
        response.resume()
        reject(new Error('HTTP ' + statusCode + ' for ' + url))
        return
      }

      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('invalid JSON from ' + url)) }
      })
    })

    request.on('error', reject)
    request.setTimeout(30000, () => request.destroy(new Error('timeout ' + url)))
  })
}

function probe(url) {
  return new Promise(resolve => {
    const request = https.get(url, { headers: { Range: 'bytes=0-2047', 'User-Agent': 'tvsmart-import/1.2' } }, response => {
      const { statusCode, headers } = response
      response.resume()

      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        resolve(probe(new URL(headers.location, url).toString()))
        return
      }

      resolve({
        status: statusCode,
        type: headers['content-type'] || '',
        range: headers['content-range'] || '',
        ok: (statusCode === 200 || statusCode === 206) && /video\/mp4/i.test(headers['content-type'] || '')
      })
    })

    request.on('error', error => resolve({ status: 0, ok: false, error: error.message }))
    request.setTimeout(60000, () => { request.destroy(); resolve({ status: 0, ok: false, error: 'timeout' }) })
  })
}

async function verifyEntry(entry) {
  const result = {
    identifier: entry.identifier,
    id: entry.id,
    title: entry.title,
    problems: [],
    sources: [],
    duration: 0,
    license: '',
    author: ''
  }

  let data

  try {
    data = await getJson(archive.metadataUrl(entry.identifier))
  } catch (error) {
    result.problems.push('metadata: ' + error.message)
    return result
  }

  const film = archive.toFilm(entry.identifier, data)

  result.duration = film.duration
  result.license = entry.license || film.license.name
  result.author = entry.author || film.creator

  if (!film.versions.length) result.problems.push('нет MP4 с известным разрешением')
  if (entry.min_duration && film.duration < entry.min_duration) {
    result.problems.push('продолжительность ' + film.duration + ' < ' + entry.min_duration)
  }
  if (!result.license) result.problems.push('лицензия не подтверждена')

  for (const version of film.versions) {
    if (isBrokenDerivative(entry.identifier, version.file)) {
      result.skipped = (result.skipped || []).concat([version.file])
      console.log('   skip ' + version.file + ': декодер не воспроизводит его')
      continue
    }

    const url = archive.downloadUrl(entry.identifier, version.file)
    const check = await probe(url)

    if (!check.ok) {
      result.problems.push('недоступен файл ' + version.file + ' (' + (check.status || check.error) + ')')
      continue
    }

    result.sources.push({
      id: entry.id + '-' + String(version.height),
      provider: 'archive',
      external_id: entry.identifier,
      playback_mode: 'native_mp4',
      page_url: film.pageUrl,
      url: url,
      quality: require(path.join(ROOT, 'src', 'online', 'core', 'util.js')).qualityLabel(version.height),
      height: version.height,
      language: entry.language || film.language || 'en',
      verified: true,
      checked_at: new Date().toISOString(),
      monetization: false,
      rights_status: entry.license && /ND|NC/.test(entry.license) ? 'restricted' : 'confirmed',
      license: result.license,
      license_url: entry.license_url || film.license.url,
      author: result.author,
      duration: version.duration,
      note: 'archive.org · ' + version.width + '×' + version.height + ' · ' + Math.round(version.size / 1048576) + ' МБ'
    })
  }

  if (!result.sources.length && !result.problems.length) result.problems.push('нет проверенных файлов')

  return result
}

function toCatalogItem(entry, verified) {
  return {
    id: entry.id,
    title: entry.title,
    original_title: entry.original_title || entry.title,
    year: entry.year,
    type: 'movie',
    runtime: verified.duration,
    genres: entry.genres || [],
    description: entry.description,
    poster: archive.posterUrl(entry.identifier),
    sources: verified.sources
  }
}

// Derivatives that a real decoder refuses (measured with tests/playback-check.js).
// Listed per archive.org item and file, so only the broken rendition is skipped
// and the working one for the same film stays in the catalog.
var BROKEN_DERIVATIVES = {
  'night_of_the_living_dead_ipod': ['night_of_the_living_dead_512kb.mp4'],
  'detour_ipod': ['Detour_512kb.mp4']
}

function isBrokenDerivative(identifier, file) {
  var list = BROKEN_DERIVATIVES[identifier]

  if (!list) return false

  return list.indexOf(String(file || '')) > -1
}

async function main() {
  const config = JSON.parse(fs.readFileSync(SOURCES, 'utf8'))
  const catalogData = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
  const parsed = schema.parse(catalogData)

  const report = {
    at: new Date().toISOString(),
    source: 'archive.org',
    curated: config.archives.length,
    verified: 0,
    rejected: 0,
    entries: []
  }

  const byId = new Map()
  const idByExternal = new Map()

  for (const item of parsed.items) {
    byId.set(item.id, item)

    // Match a curated id (`open-sita-sings-the-blues`) with the importer's own
    // id (`sita-sings-the-blues`): without this the importer would add a second
    // card for a film that is already published.
    if (item.id.indexOf('open-') === 0) idByExternal.set(item.id.slice(5), item.id)
  }

  for (const entry of config.archives) {
    process.stdout.write('verify ' + entry.identifier + ' ... ')

    const result = await verifyEntry(entry)

    report.entries.push(result)

    const targetId = idByExternal.get(entry.id) || entry.id

    if (result.problems.length) {
      report.rejected++

      const previous = byId.get(targetId)

      // A partially verified film still has usable renditions: keep the ones
      // that passed instead of falling back to a previous catalog entry that
      // may still contain a file the decoder refuses.
      if (result.sources.length && previous) {
        byId.set(targetId, Object.assign({}, previous, {
          sources: result.sources,
          note: 'частично проверено: ' + result.problems.join('; ')
        }))

        console.log('PARTIAL (' + result.problems.join('; ') + ') · сохранено ' + result.sources.length + ' качеств')
        continue
      }

      console.log('REJECT (' + result.problems.join('; ') + ')')
      continue
    }

    report.verified++
    byId.set(targetId, toCatalogItem(Object.assign({}, entry, { id: targetId }), result))

    console.log('ok · ' + result.sources.length + ' качеств · ' + Math.round(result.duration / 60) + ' мин')
  }

  report.available = report.verified
  report.totalSources = report.entries.reduce((sum, entry) => sum + entry.sources.length, 0)

  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  if (DRY) {
    console.log('\nDry run: catalog not written. Report: ' + path.relative(ROOT, REPORT))
  } else {
    const items = Array.from(byId.values())
    const document = schema.serialize(items, {
      title: catalogData.title,
      license_note: catalogData.license_note
    })

    const tmp = CATALOG + '.tmp'

    fs.writeFileSync(tmp, JSON.stringify(document, null, 2) + '\n', 'utf8')

    // Atomic replace: never leave a half-written catalog behind.
    fs.renameSync(tmp, CATALOG)

    console.log('\nCatalog updated: ' + document.items.length + ' items, schema ' + document.schema)
  }

  console.log('verified ' + report.verified + ' / ' + report.curated + ', rejected ' + report.rejected)

  if (report.verified === 0) {
    console.error('\nNothing was verified: the catalog was NOT overwritten with empty data.')
    process.exit(1)
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

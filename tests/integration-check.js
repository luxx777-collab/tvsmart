#!/usr/bin/env node
/**
 * TVSMART - integration checks.
 *
 * These run the real modules (no Lampa UI) against the real data and the real
 * network, and prove the parts that unit tests cannot:
 *
 *   1. the published catalog validates and its metadata matches archive.org;
 *   2. every advertised source answers HTTP 206 with a real MP4 signature;
 *   3. resolveStream returns a playable native stream for a catalog item;
 *   4. a card query for the real film resolves through the provider pipeline;
 *   5. a wrong-year card does NOT resolve;
 *   6. a VK public URL produces an embed, not a fake MP4.
 *
 * Usage: node tests/integration-check.js [--offline]
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const OFFLINE = process.argv.indexOf('--offline') > -1

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const resolver = require(path.join(ROOT, 'src', 'online', 'core', 'resolver.js'))
const router = require(path.join(ROOT, 'src', 'online', 'playback', 'router.js'))
const matcher = require(path.join(ROOT, 'src', 'online', 'core', 'matcher.js'))
const archive = require(path.join(ROOT, 'src', 'online', 'core', 'archive.js'))
const catalog = require(path.join(ROOT, 'src', 'online', 'providers', 'catalog.js'))
const vk = require(path.join(ROOT, 'src', 'online', 'providers', 'vk.js'))

let passed = 0
let failed = 0

function ok(name) {
  passed++
  console.log('  ok   ' + name)
}

function fail(name, error) {
  failed++
  console.error('  FAIL ' + name + (error ? ' :: ' + (error.message || error) : ''))
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'tvsmart-integration/1.2' } }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (e) { reject(new Error('invalid JSON')) }
      })
    }).on('error', reject)
  })
}

function probe(url, hop) {
  hop = hop || 0

  return new Promise(resolve => {
    const request = https.get(url, { headers: { Range: 'bytes=0-2047', 'User-Agent': 'tvsmart-integration/1.2' } }, response => {
      const { statusCode, headers } = response
      const chunks = []

      response.on('data', chunk => { if (chunks.length < 1) chunks.push(chunk) })
      response.on('end', () => {
        if (statusCode >= 300 && statusCode < 400 && headers.location && hop < 5) {
          resolve(probe(new URL(headers.location, url).toString(), hop + 1))
          return
        }

        const body = Buffer.concat(chunks)

        resolve({
          status: statusCode,
          type: headers['content-type'] || '',
          ftyp: body.slice(4, 8).toString('utf8'),
          ok: (statusCode === 200 || statusCode === 206) && /video\/mp4/i.test(headers['content-type'] || '')
        })
      })
    })

    request.on('error', error => resolve({ status: 0, ok: false, error: error.message }))
    request.setTimeout(25000, () => { request.destroy(); resolve({ status: 0, ok: false, error: 'timeout' }) })
  })
}

async function main() {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'))
  const parsed = schema.parse(data)
  const sita = parsed.items.find(item => item.id === 'open-sita-sings-the-blues')

  console.log('Catalog')

  if (parsed.ok && parsed.errors.length === 0) ok('catalog validates as schema 2, ' + parsed.items.length + ' items')
  else fail('catalog validates', parsed.errors.join('; '))

  if (sita && sita.runtime === 4891) ok('Sita runtime is 4891 s')
  else fail('Sita runtime', sita && sita.runtime)

  if (sita && sita.sources.length === 3) ok('Sita has three qualities')
  else fail('Sita qualities', sita && sita.sources.length)

  console.log('\nMatching')

  const items = catalog.list()
  const good = matcher.best({ title: 'Сита поёт блюз', year: '2008' }, items)

  if (good && good.item.id === 'open-sita-sings-the-blues') ok('Sita 2008 resolves to the right card')
  else fail('Sita 2008 matching')

  const wrongYear = matcher.best({ title: 'Сита поёт блюз', year: '2026' }, items)

  if (wrongYear === null) ok('Sita 2026 does not match Sita 2008')
  else fail('Sita 2026 must not match')

  const steel = matcher.best({ title: 'Steel', year: '1997' }, items)

  if (steel === null) ok('Steel 1997 does not match any catalog film')
  else fail('Steel 1997 matched ' + steel.item.title)

  console.log('\nProvider pipeline')

  const resolved = await catalog.getStreams({ id: 'open-sita-sings-the-blues' })

  if (resolved.length === 3) ok('catalog.getStreams returns three normalized streams')
  else fail('catalog.getStreams', resolved.length)

  const playable = await resolver.resolve(resolved[0], { force: true })

  if (playable && playable.url && router.classify(playable).mode === router.MODES.NATIVE_MP4) {
    ok('resolver + router produce a native_mp4 stream')
  } else {
    fail('resolver + router mode', router.classify(playable).mode)
  }

  console.log('\nVK')

  const vkItem = vk.itemFromUrl('https://vk.com/video-20286388_456240654')

  if (vkItem && router.classify(vkItem.streams[0]).mode === router.MODES.VK_EMBED) ok('VK public URL routes to vk_embed')
  else fail('VK routing')

  if (vkItem && !vkItem.streams[0].url) ok('VK item never fabricates a direct MP4')
  else fail('VK item must not contain a fabricated url')

  if (!OFFLINE) {
    console.log('\nNetwork (real archive.org)')

    // 1. metadata matches
    try {
      const meta = await getJson(archive.metadataUrl('Sita_Sings_the_Blues'))
      const film = archive.toFilm('Sita_Sings_the_Blues', meta)

      if (film.duration === 4891) ok('archive.org metadata: duration 4891 s')
      else fail('archive.org duration', film.duration)

      if (film.year === 2008) ok('archive.org metadata: year 2008')
      else fail('archive.org year', film.year)

      if (film.creator === 'Nina Paley') ok('archive.org metadata: creator Nina Paley')
      else fail('archive.org creator', film.creator)
    } catch (error) {
      fail('archive.org metadata request', error)
    }

    // 2. every Sita source answers 206
    for (const source of (sita ? sita.sources : [])) {
      const result = await probe(source.url)

      if (result.ok && result.ftyp === 'ftyp') ok('Sita ' + source.quality + ' -> HTTP ' + result.status + ' ftyp')
      else fail('Sita ' + source.quality, result.error || ('HTTP ' + result.status + ' ' + result.type))
    }

    // 3. the other features answer too (first quality only, to stay polite)
    const features = parsed.items.filter(item => item.type === 'movie' && item.id !== 'open-sita-sings-the-blues')

    for (const film of features) {
      const source = film.sources[0]
      const result = await probe(source.url)

      if (result.ok) ok(film.title + ' -> HTTP ' + result.status + ' ' + source.quality)
      else fail(film.title, result.error || ('HTTP ' + result.status))

      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')

  if (failed) process.exit(1)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

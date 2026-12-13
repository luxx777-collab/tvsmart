#!/usr/bin/env node
/**
 * Real network check for every media URL bundled with TVSMART.
 *
 * For each URL: HTTPS only, ranged GET (not HEAD), HTTP 200/206 and a real
 * container signature (ftyp for MP4, #EXTM3U for HLS). Prints a table.
 *
 * Usage: node tests/media-check.js
 */
'use strict'

const https = require('https')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

const catalog = require(path.join(ROOT, 'data', 'catalog.json'))
const testPlugin = require('fs').readFileSync(path.join(ROOT, 'src', 'test', 'main.js'), 'utf8')

const urls = new Map()

function add(label, url) {
  if (!url) return
  if (!urls.has(url)) urls.set(url, label)
}

// Test plugin media
for (const match of testPlugin.matchAll(/url:\s*'(https:\/\/[^']+)'/g)) add('test.js', match[1])

// Demo provider
const demo = require(path.join(ROOT, 'src', 'online', 'providers', 'demo.js'))
for (const item of demo._items()) {
  for (const stream of item.streams) add('demo', stream.url)
}

// Open catalog (schema 2: sources, not streams; v1 is migrated on read)
const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const catalogParsed = schema.parse(catalog)

for (const item of catalogParsed.items) {
  for (const source of item.sources) {
    const url = source.url || source.embed_url

    if (url) add('catalog', url)
  }
}

// Clips demo catalog (v2)
const clipsData = require(path.join(ROOT, 'data', 'clips-demo.json'))
for (const item of clipsData.items) add('clips', item.playback.url)

function get(url, headers, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers, timeout: 20000 }, response => {
      const { statusCode, headers: responseHeaders } = response

      if (statusCode >= 300 && statusCode < 400 && responseHeaders.location && redirects < 4) {
        response.resume()
        const next = new URL(responseHeaders.location, url).toString()
        resolve(get(next, headers, redirects + 1))
        return
      }

      const chunks = []
      let size = 0

      response.on('data', chunk => {
        if (size < 4096) chunks.push(chunk)
        size += chunk.length
        if (size > 8192) response.destroy()
      })

      response.on('end', () => resolve({
        status: statusCode,
        headers: responseHeaders,
        body: Buffer.concat(chunks),
        finalUrl: url
      }))

      response.on('error', reject)
    })

    request.on('timeout', () => {
      request.destroy(new Error('timeout'))
    })

    request.on('error', reject)
  })
}

async function verify(label, url) {
  const started = Date.now()
  let lastError = null

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const isHls = /\.m3u8(\?|$)/i.test(url)
      const requestHeaders = {
        Accept: isHls ? 'application/vnd.apple.mpegurl, application/x-mpegURL, */*' : '*/*',
        'User-Agent': 'TVSMART media check'
      }

      if (!isHls) requestHeaders.Range = 'bytes=0-2047'

      const response = await get(url, requestHeaders)

      const contentType = String(response.headers['content-type'] || '')
      const body = response.body
      let signature = ''

      if (isHls) {
        signature = body.slice(0, 64).toString('utf8').replace(/\s+/g, ' ').slice(0, 40)
      } else {
        signature = body.slice(4, 8).toString('utf8')
      }

      const okStatus = response.status === 200 || response.status === 206
      const okSignature = isHls
        ? body.slice(0, 128).toString('utf8').replace(/^\uFEFF/, '').indexOf('#EXTM3U') === 0
        : signature === 'ftyp'

      return {
        label,
        url,
        status: response.status,
        contentType,
        signature,
        ok: okStatus && okSignature,
        https: url.startsWith('https://'),
        ms: Date.now() - started
      }
    } catch (error) {
      lastError = error
    }
  }

  return {
    label,
    url,
    status: 0,
    contentType: '',
    signature: '',
    ok: false,
    https: url.startsWith('https://'),
    ms: Date.now() - started,
    error: lastError ? lastError.message : 'unknown error'
  }
}

;(async () => {
  const results = []

  for (const [url, label] of urls) {
    process.stdout.write(`checking ${label}: ${url.slice(0, 90)} ... `)
    const result = await verify(label, url)
    results.push(result)
    console.log(result.ok ? 'ok' : 'FAIL')
    console.log(`   ${result.status} ${result.contentType} | ${result.signature || result.error} | ${result.ms} ms`)
  }

  const failed = results.filter(result => !result.ok)

  console.log(`\n${results.length} URLs, ${failed.length} failed`)

  if (failed.length) {
    for (const result of failed) console.error(`FAIL ${result.label} ${result.url}`)
    process.exit(1)
  }

  console.log('All media URLs are reachable over HTTPS and have a valid container signature')
})()

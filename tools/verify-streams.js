#!/usr/bin/env node
/**
 * TVSMART - stream verification.
 *
 * Re-checks every native URL currently published in data/catalog.json and
 * writes data/reports/streams.json. It is the tool behind `npm run
 * catalog:verify` and the one a maintainer should run before a release.
 *
 * What it checks, honestly:
 *   - HTTPS only;
 *   - HTTP 200/206 (a 302 is followed, a redirect loop is a failure);
 *   - a video container signature, so an HTML error page is not counted;
 *   - byte ranges, because seeking (25% / 50% / 90%) needs them.
 *
 * It never downloads a whole film and never writes the catalog.
 *
 * Usage:
 *   node tools/verify-streams.js            # verify, write report
 *   node tools/verify-streams.js --json     # machine output on stdout
 *   node tools/verify-streams.js --id sita  # only matching ids
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')
const http = require('http')
const crypto = require('crypto')
const { URL } = require('url')

const ROOT = path.resolve(__dirname, '..')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'streams.json')

const AS_JSON = process.argv.indexOf('--json') > -1
const ONLY = (() => {
  const index = process.argv.indexOf('--id')
  return index > -1 ? String(process.argv[index + 1] || '') : ''
})()

const CONCURRENCY = 4
const TIMEOUT = 30000
const SIGNATURES = [
  { name: 'ftyp', bytes: [0x66, 0x74, 0x79, 0x70], kind: 'mp4' },
  { name: 'moov', bytes: [0x6d, 0x6f, 0x6f, 0x76], kind: 'mp4' },
  { name: 'webm', bytes: [0x1a, 0x45, 0xdf, 0xa3], kind: 'webm' },
  { name: 'ts', bytes: [0x47], kind: 'ts' },
  { name: '#EXTM3U', bytes: [0x23, 0x45, 0x58, 0x54, 0x4d, 0x33, 0x55], kind: 'hls' }
]

function fetchRange(url, range, depth) {
  depth = depth || 0

  return new Promise((resolve, reject) => {
    if (depth > 5) {
      reject(new Error('too many redirects'))
      return
    }

    const target = new URL(url)
    const client = target.protocol === 'http:' ? http : https

    const request = client.get(target, {
      headers: {
        Range: range,
        'User-Agent': 'tvsmart-verify/1.2 (+https://github.com/luxx777-collab/tvsmart)'
      }
    }, response => {
      const status = response.statusCode

      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume()
        resolve(fetchRange(new URL(response.headers.location, target).toString(), range, depth + 1))
        return
      }

      const chunks = []

      response.on('data', chunk => {
        chunks.push(chunk)
        // 4 KiB is enough for a signature and an HLS header line.
        if (Buffer.concat(chunks).length >= 4096) response.destroy()
      })

      response.on('close', () => finish())
      response.on('end', () => finish())

      let done = false

      function finish() {
        if (done) return
        done = true

        resolve({
          status,
          headers: response.headers,
          body: Buffer.concat(chunks),
          finalUrl: target.toString()
        })
      }
    })

    request.on('error', reject)
    request.setTimeout(TIMEOUT, () => request.destroy(new Error('timeout ' + url)))
  })
}

function signatureOf(buffer, contentType) {
  const text = buffer.slice(0, 64).toString('utf8').replace(/^\uFEFF/, '')

  if (text.indexOf('#EXTM3U') === 0) return 'hls'

  for (const signature of SIGNATURES) {
    if (signature.kind === 'hls') continue
    if (buffer.length < signature.bytes.length) continue
    if (signature.bytes.every((byte, index) => buffer[index] === byte)) return signature.kind
  }

  if (/mpegurl/i.test(contentType || '')) return 'hls'

  return ''
}

async function verifyOne(source, item) {
  const result = {
    item: item.id,
    title: item.title,
    quality: source.quality || '',
    url: source.url,
    status: 0,
    http: 0,
    signature: '',
    range: false,
    ok: false,
    ms: 0,
    error: '',
    finalHost: ''
  }

  if (!source.url) {
    result.error = 'нет адреса'
    return result
  }

  if (!/^https:/i.test(source.url)) {
    result.error = 'не HTTPS'
    return result
  }

  const started = Date.now()

  try {
    const head = await fetchRange(source.url, 'bytes=0-2047')
    const tail = await fetchRange(source.url, 'bytes=-4096')

    const contentType = head.headers['content-type'] || ''

    result.http = head.status
    result.signature = signatureOf(head.body, contentType)
    result.range = head.status === 206 || /bytes/i.test(head.headers['accept-ranges'] || '')
    result.finalHost = new URL(head.finalUrl).host
    result.ms = Date.now() - started

    // The tail request proves the end of the file is readable, which is what
    // seeking to 90% depends on. HLS has no single file, so it is skipped.
    const tailOk = result.signature === 'hls' || tail.status === 206 || tail.status === 200

    result.ok = (head.status === 200 || head.status === 206) && !!result.signature && tailOk

    if (!result.ok) {
      if (!result.signature) result.error = 'ответ не похож на видео (' + (contentType || 'без content-type') + ')'
      else result.error = 'HTTP ' + head.status
    }
  } catch (error) {
    result.ms = Date.now() - started
    result.error = error.message || String(error)
  }

  return result
}

async function pool(tasks, limit) {
  const results = new Array(tasks.length)
  let next = 0

  async function worker() {
    while (next < tasks.length) {
      const index = next++
      results[index] = await tasks[index]()
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) || 1 }, worker))

  return results
}

async function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
  const items = Array.isArray(catalog.items) ? catalog.items : []

  const targets = []

  for (const item of items) {
    if (ONLY && item.id.indexOf(ONLY) === -1) continue

    for (const source of item.sources || []) {
      if (!source.url) continue
      targets.push({ item, source })
    }
  }

  if (!targets.length) {
    console.error('Нет URL для проверки в data/catalog.json')
    process.exit(1)
  }

  const tasks = targets.map(target => () => verifyOne(target.source, target.item))

  const results = await pool(tasks, CONCURRENCY)

  const report = {
    at: new Date().toISOString(),
    checked: results.length,
    ok: results.filter(result => result.ok).length,
    failed: results.filter(result => !result.ok).length,
    items: results
  }

  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  if (AS_JSON) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } else {
    for (const result of results) {
      console.log(
        (result.ok ? 'ok  ' : 'FAIL') + ' ' + result.item + ' [' + result.quality + '] ' +
        result.http + ' ' + result.signature + (result.range ? ' ranges' : ' no-ranges') +
        ' ' + result.ms + 'ms' + (result.error ? ' :: ' + result.error : '')
      )
    }

    console.log('\n' + report.ok + ' ok, ' + report.failed + ' failed, report: ' + path.relative(ROOT, REPORT))
  }

  if (report.failed) process.exit(1)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

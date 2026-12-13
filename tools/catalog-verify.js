#!/usr/bin/env node
/**
 * TVSMART - catalog verifier.
 *
 * Checks every source in data/catalog.json against the real server:
 * HTTPS only, ranged GET, HTTP 200/206 and a real container signature
 * (ftyp for MP4, #EXTM3U for HLS). Prints a per-item table and exits non-zero
 * when a *published* (verified: true) source is broken.
 *
 * Sources that were never verified are reported as "unverified" and do not
 * fail the check - they are explicitly not promised to work.
 *
 * Usage: node tools/catalog-verify.js [--limit N] [--json]
 */
'use strict'

const fs = require('fs')
const path = require('path')
const https = require('https')

const ROOT = path.resolve(__dirname, '..')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'verify.json')

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))

const JSON_OUT = process.argv.indexOf('--json') > -1
const LIMIT_INDEX = process.argv.indexOf('--limit')
const LIMIT = LIMIT_INDEX > -1 ? parseInt(process.argv[LIMIT_INDEX + 1], 10) : 0

function probe(url, hop) {
  hop = hop || 0

  return new Promise(resolve => {
    const isHls = /\.m3u8(\?|$)/i.test(url)

    const request = https.get(url, {
      headers: Object.assign(
        { 'User-Agent': 'tvsmart-verify/1.2' },
        isHls ? { Accept: 'application/vnd.apple.mpegurl, */*' } : { Range: 'bytes=0-2047' }
      )
    }, response => {
      const { statusCode, headers } = response
      const chunks = []

      response.on('data', chunk => {
        if (chunks.length < 2) chunks.push(chunk)
      })

      response.on('end', () => {
        if (statusCode >= 300 && statusCode < 400 && headers.location && hop < 5) {
          resolve(probe(new URL(headers.location, url).toString(), hop + 1))
          return
        }

        const body = Buffer.concat(chunks)
        const head = body.slice(0, 128).toString('utf8').replace(/^\uFEFF/, '')
        const signature = isHls ? head.slice(0, 40) : body.slice(4, 8).toString('utf8')

        const okStatus = statusCode === 200 || statusCode === 206
        const okSignature = isHls ? head.indexOf('#EXTM3U') === 0 : signature === 'ftyp'

        resolve({
          status: statusCode,
          contentType: headers['content-type'] || '',
          signature: signature,
          ok: okStatus && okSignature,
          finalUrl: url
        })
      })
    })

    request.on('error', error => resolve({ status: 0, ok: false, error: error.message }))
    request.setTimeout(25000, () => { request.destroy(); resolve({ status: 0, ok: false, error: 'timeout' }) })
  })
}

async function main() {
  const data = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
  const parsed = schema.parse(data)
  const report = {
    at: new Date().toISOString(),
    schema: parsed.schema,
    items: parsed.items.length,
    schemaErrors: parsed.errors,
    checked: 0,
    ok: 0,
    broken: [],
    unverified: 0
  }

  let checked = 0

  for (const item of parsed.items) {
    for (const source of item.sources) {
      if (!source.url) continue
      if (LIMIT && checked >= LIMIT) break

      checked++
      report.checked++

      const result = await probe(source.url)

      if (result.ok) {
        report.ok++
        if (!JSON_OUT) console.log('  ok   ' + item.id + ' · ' + (source.quality || 'auto') + ' · ' + result.status + ' ' + result.contentType)
      }
      else if (source.verified) {
        report.broken.push({
          item: item.id,
          source: source.id,
          url: source.url,
          status: result.status,
          error: result.error || ('подпись ' + result.signature)
        })

        console.error('  FAIL ' + item.id + ' · ' + (source.quality || 'auto') + ' · ' + result.status + ' ' + (result.error || result.signature))
      }
      else {
        report.unverified++
        if (!JSON_OUT) console.log('  skip ' + item.id + ' · источник не проверялся')
      }

      if (process.env.CI) await new Promise(resolve => setTimeout(resolve, 250))
    }
  }

  report.verifiedOk = report.broken.length === 0

  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  if (JSON_OUT) console.log(JSON.stringify(report, null, 2))
  else {
    console.log('\n' + report.checked + ' проверено, ' + report.ok + ' доступно, ' + report.broken.length + ' сломано')
    console.log('Отчёт: ' + path.relative(ROOT, REPORT))
  }

  if (report.broken.length) process.exit(1)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})

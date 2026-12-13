#!/usr/bin/env node
/**
 * Real playback check in Chrome.
 *
 * Each bundled media URL is loaded into a muted <video> (HLS through hls.js,
 * the same library Lampa ships), played for a few seconds and measured:
 * played seconds, resolution, duration, readyState.
 *
 * This proves that playback works, not just that the server answers 200.
 *
 * Usage: node tests/playback-check.js [seconds]
 */
'use strict'

const path = require('path')
const fs = require('fs')
const { chromium } = require('playwright')

const { start } = require('../tools/serve')
const { ensure } = require('./vendor-setup')

ensure()

const ROOT = path.resolve(__dirname, '..')
const SECONDS = Number(process.argv[2] || 6)
const ARTIFACTS = path.join(__dirname, 'artifacts')

const catalog = require(path.join(ROOT, 'data', 'catalog.json'))
const clipsData = require(path.join(ROOT, 'data', 'clips-demo.json'))
const demo = require(path.join(ROOT, 'src', 'online', 'providers', 'demo.js'))

const targets = []

function add(label, url, type) {
  if (targets.some(item => item.url === url)) return
  targets.push({ label, url, type })
}

for (const item of demo._items()) {
  for (const stream of item.streams) add('demo: ' + item.title, stream.url, stream.type)
}

for (const item of catalog.items) {
  // Catalog v2 separates a film from its sources. A source without a native
  // URL (an embed) cannot be measured in a <video> element.
  for (const source of (item.sources || [])) {
    if (!source.url) continue

    add('catalog: ' + item.title, source.url, /m3u8/.test(source.url) ? 'hls' : 'mp4')
  }
}

for (const item of clipsData.items) {
  add('clips: ' + item.title, item.playback.url, item.playback.format)
}

function pageHtml() {
  return '<!doctype html><html><head><meta charset="utf-8"><title>playback</title></head><body>' +
    '<script src="/tests/vendor/hls.min.js"></script>' +
    '<video id="v" muted playsinline preload="auto" style="width:640px"></video>' +
    '</body></html>'
}

async function measure(page, url, type) {
  await page.goto('about:blank')

  await page.setContent(pageHtml(), { waitUntil: 'load' })

  return page.evaluate(({ url, type, seconds }) => {
    return new Promise(resolve => {
      const video = document.getElementById('v')
      const started = Date.now()
      let hls = null
      let firstFrame = 0
      let levels = 0
      let height = 0
      let width = 0

      function finish(status, error) {
        const result = {
          status,
          error: error || '',
          played: Math.round((video.currentTime || 0) * 10) / 10,
          duration: Math.round((video.duration || 0) * 10) / 10,
          width: video.videoWidth || width,
          height: video.videoHeight || height,
          levels,
          msToFirstFrame: firstFrame ? firstFrame - started : 0,
          readyState: video.readyState
        }

        try { video.pause() } catch (e) {}
        if (hls) { try { hls.destroy() } catch (e) {} }

        resolve(result)
      }

      video.addEventListener('playing', () => {
        if (!firstFrame) firstFrame = Date.now()

        setTimeout(() => finish('ok'), seconds * 1000)
      })

      video.addEventListener('error', () => {
        finish('error', video.error ? 'code ' + video.error.code + ' ' + (video.error.message || '') : 'unknown media error')
      })

      setTimeout(() => finish(video.currentTime > 0 ? 'ok' : 'timeout', video.currentTime > 0 ? '' : 'no playback in 60s'), 60000)

      if (type === 'hls') {
        if (window.Hls && window.Hls.isSupported()) {
          hls = new window.Hls({ enableWorker: false })

          hls.on(window.Hls.Events.MANIFEST_PARSED, (event, data) => {
            levels = data.levels ? data.levels.length : 0
          })

          hls.on(window.Hls.Events.LEVEL_SWITCHED, (event, data) => {
            const level = hls.levels[data.level]

            if (level) {
              height = level.height || height
              width = level.width || width
            }
          })

          hls.on(window.Hls.Events.ERROR, (event, data) => {
            if (data && data.fatal) finish('error', 'hls: ' + data.details)
          })

          hls.loadSource(url)
          hls.attachMedia(video)
        }
        else {
          video.src = url
        }
      }
      else {
        video.src = url
      }

      const attempt = video.play()

      if (attempt && attempt.catch) {
        attempt.catch(error => {
          if (error && error.name !== 'AbortError') finish('error', 'play(): ' + error.message)
        })
      }
    })
  }, { url, type, seconds: SECONDS })
}

;(async () => {
  const server = await start(0)
  const base = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage()

  fs.mkdirSync(ARTIFACTS, { recursive: true })

  const results = []

  for (const target of targets) {
    process.stdout.write('play ' + target.label + ' [' + target.type + '] ... ')
    const result = await measure(page, target.url, target.type)
    results.push(Object.assign({}, target, result))

    console.log(
      (result.status === 'ok' ? 'ok' : 'FAIL') +
      ' | played ' + result.played + 's' +
      ' | ' + result.width + 'x' + result.height +
      ' | duration ' + result.duration + 's' +
      ' | first frame ' + result.msToFirstFrame + 'ms' +
      (result.levels ? ' | levels ' + result.levels : '') +
      (result.error ? ' | ' + result.error : '')
    )
  }

  fs.writeFileSync(path.join(ARTIFACTS, 'playback.json'), JSON.stringify({
    at: new Date().toISOString(),
    seconds: SECONDS,
    results
  }, null, 2))

  console.log('\nplayback.json saved to tests/artifacts/playback.json')

  const failed = results.filter(item => item.status !== 'ok' || item.played < 1)

  console.log(results.length + ' URLs, ' + failed.length + ' failed')

  for (const item of failed) console.error('FAIL ' + item.label + ' ' + item.url + ' :: ' + item.error)

  await browser.close()
  server.close()

  if (failed.length) process.exit(1)
})().catch(error => {
  console.error(error)
  process.exit(1)
})

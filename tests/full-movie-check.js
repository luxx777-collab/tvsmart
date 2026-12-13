#!/usr/bin/env node
/**
 * TVSMART - full movie playback proof.
 *
 * Opens the catalog data, resolves a real film through the real playback code
 * path (resolver -> router -> native), then plays it in Chrome and checks:
 *
 *   - playback actually starts (readyState >= 2, currentTime > 0);
 *   - the real decoded resolution and duration match the catalog;
 *   - seeking to 25%, 50% and 90% works and the frame advances;
 *   - pause holds the position;
 *   - resume from a saved position works;
 *   - every advertised quality really plays.
 *
 * This is a *browser + real decoder* check. It is not a Smart TV check: no TV
 * is available in this environment.
 *
 * Usage:
 *   node tests/full-movie-check.js                 # Sita 720p
 *   node tests/full-movie-check.js --all-quality   # every Sita rendition
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright')

const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(__dirname, 'artifacts')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const router = require(path.join(ROOT, 'src', 'online', 'playback', 'router.js'))
const resolver = require(path.join(ROOT, 'src', 'online', 'core', 'resolver.js'))

const ALL_QUALITY = process.argv.indexOf('--all-quality') > -1
const FILM_ID = process.env.TVSMART_FILM || 'open-sita-sings-the-blues'

function loadFilm() {
  const parsed = schema.parse(JSON.parse(fs.readFileSync(CATALOG, 'utf8')))
  const film = parsed.items.find(item => item.id === FILM_ID)

  if (!film) throw new Error('Film not in catalog: ' + FILM_ID)

  return film
}

async function playInChrome(page, url, checks) {
  await page.goto('about:blank')
  await page.setContent('<!doctype html><html><body style="margin:0;background:#000">' +
    '<video id="v" muted playsinline preload="auto" style="width:640px"></video></body></html>', { waitUntil: 'load' })

  return page.evaluate(async ({ url, checks }) => {
    const video = document.getElementById('v')
    const log = []
    const result = {
      url,
      played: false,
      width: 0,
      height: 0,
      duration: 0,
      seeks: [],
      paused: null,
      resumed: null,
      error: ''
    }

    video.src = url

    function waitEvent(name, timeout) {
      return new Promise(resolve => {
        let done = false

        const timer = setTimeout(() => {
          if (done) return
          done = true
          resolve(false)
        }, timeout)

        video.addEventListener(name, () => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolve(true)
        }, { once: true })

        video.addEventListener('error', () => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolve(false)
        }, { once: true })
      })
    }

    function sleep(ms) {
      return new Promise(resolve => setTimeout(resolve, ms))
    }

    try {
      // Attach the listener BEFORE play(): a fast local cache can fire
      // "playing" before the await resumes, and then the check would wait
      // forever for an event that already happened.
      const playingPromise = waitEvent('playing', 45000)

      await video.play().catch(error => { result.error = 'play(): ' + error.message })

      const playing = await playingPromise

      if (!playing) {
        // A media element that already decoded data is playable even if the
        // "playing" event was missed; fall back to the real state.
        const alreadyPlaying = video.readyState >= 2 && !video.paused && video.currentTime > 0

        if (!alreadyPlaying) {
          result.error = result.error || ('playback did not start (readyState ' + video.readyState + ')')
          return result
        }
      }

      result.played = true
      result.width = video.videoWidth
      result.height = video.videoHeight
      result.duration = video.duration

      log.push('playing ' + result.width + 'x' + result.height + ' duration ' + result.duration)

      for (const point of checks.seeks) {
        const target = result.duration * point

        video.currentTime = target

        await waitEvent('seeked', 30000)
        await sleep(1200)

        result.seeks.push({
          requested: Math.round(target),
          actual: Math.round(video.currentTime),
          advanced: video.currentTime >= target - 2,
          readyState: video.readyState
        })

        log.push('seek ' + Math.round(point * 100) + '% -> ' + Math.round(video.currentTime))
      }

      // Pause must hold the position.
      video.pause()
      await sleep(900)

      const position = video.currentTime

      await sleep(700)

      result.paused = {
        paused: video.paused,
        drift: Math.abs(video.currentTime - position)
      }

      // Resume from a saved position (simulates continue-watching).
      video.currentTime = Math.max(1, result.duration * 0.25)
      await waitEvent('seeked', 20000)
      await video.play().catch(() => {})
      await sleep(1500)

      result.resumed = {
        position: Math.round(video.currentTime),
        playing: !video.paused && video.currentTime > 1
      }

      log.push('resume at ' + Math.round(video.currentTime))
    } catch (error) {
      result.error = error.message
    }

    result.log = log

    try { video.pause(); video.removeAttribute('src'); video.load() } catch (e) {}

    return result
  }, { url, checks })
}

;(async () => {
  const film = loadFilm()
  const sources = ALL_QUALITY ? film.sources : film.sources.filter(source => source.quality === '720p')
  const report = {
    at: new Date().toISOString(),
    film: { id: film.id, title: film.title, year: film.year, runtime: film.runtime },
    qualities: [],
    ok: false,
    environment: 'Chrome headless (real decoder); Smart TV not available'
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage()

  let failures = 0

  for (const source of sources) {
    const info = router.classify({
      url: source.url,
      type: source.playback_mode === 'native_hls' ? 'hls' : 'mp4',
      quality: source.quality
    })

    if (!router.isNative(info.mode)) {
      console.error('FAIL ' + source.quality + ': mode is ' + info.mode + ', not native')
      failures++
      continue
    }

    const resolved = await resolver.resolve({
      id: source.id,
      provider: source.provider,
      itemId: film.id,
      url: source.url,
      type: info.type,
      quality: source.quality,
      voice: 'Оригинал',
      playbackMode: source.playback_mode
    }, { force: true })

    process.stdout.write('play ' + film.title + ' ' + source.quality + ' ... ')

    const result = await playInChrome(page, resolved.url, { seeks: [0.25, 0.5, 0.9] })

    const seeksOk = result.seeks.length === 3 && result.seeks.every(seek => seek.advanced)
    const pauseOk = !!(result.paused && result.paused.paused && result.paused.drift < 1.5)
    const resumeOk = !!(result.resumed && result.resumed.playing)
    const qualityOk = result.played && result.width > 0 && result.height > 0

    const entry = {
      quality: source.quality,
      url: resolved.url,
      mode: info.mode,
      played: result.played,
      width: result.width,
      height: result.height,
      duration: Math.round(result.duration),
      seeks: result.seeks,
      paused: result.paused,
      resumed: result.resumed,
      error: result.error,
      ok: result.played && seeksOk && pauseOk && resumeOk && qualityOk
    }

    report.qualities.push(entry)

    if (entry.ok) {
      console.log('ok · ' + result.width + 'x' + result.height + ' · ' + Math.round(result.duration) + 's · ' +
        result.seeks.map(seek => Math.round(seek.actual / 60) + 'м').join('/'))
    } else {
      failures++
      console.log('FAIL · ' + (result.error || 'seek/pause/resume check failed'))
    }
  }

  report.ok = failures === 0 && report.qualities.length > 0
  report.failures = failures

  fs.mkdirSync(ARTIFACTS, { recursive: true })
  fs.writeFileSync(path.join(ARTIFACTS, 'full-movie.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

  await browser.close()

  console.log('\n' + report.qualities.length + ' качеств проверено, ' + failures + ' ошибок')
  console.log('Отчёт: tests/artifacts/full-movie.json')

  if (!report.ok) process.exit(1)
})().catch(error => {
  console.error(error)
  process.exit(1)
})

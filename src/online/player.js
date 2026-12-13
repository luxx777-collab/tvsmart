/**
 * TVSMART Online - playback.
 *
 * Playback is delegated to Lampa's own player (Lampa.Player.play), so the user
 * keeps the familiar controls, subtitles and quality panel. This module only:
 *  - builds the play payload (url, quality map, resume position, card);
 *  - measures time to first frame (honest diagnostics);
 *  - stores continue-watching progress in its own storage;
 *  - updates per-stream success statistics used by ranking.
 */
'use strict'

var util = require('./core/util')
var store = require('./core/store')
var manifest = require('./core/manifest')

var hooked = false
var session = null
var lastError = ''

function playerReady() {
  return !!(typeof window !== 'undefined' && window.Lampa && window.Lampa.Player &&
    util.isFunction(window.Lampa.Player.play))
}

function video() {
  try {
    if (window.Lampa && window.Lampa.PlayerVideo && util.isFunction(window.Lampa.PlayerVideo.video)) {
      return window.Lampa.PlayerVideo.video()
    }
  }
  catch (e) { /* ignore */ }

  return null
}

function notify(message, style) {
  try {
    if (window.Lampa && window.Lampa.Noty) {
      window.Lampa.Noty.show(util.esc(message), style ? { style: style, time: 4000 } : { time: 3000 })
    }
  }
  catch (e) { /* ignore */ }
}

function saveHistory(final) {
  if (!session) return

  var current = session.current || 0
  var duration = session.duration || 0

  if (!store.saveProgressEnabled()) return
  if (current < 10) return
  if (duration > 0 && current > duration - 8) return

  store.historySet({
    key: store.historyKey(session.item.provider, session.item.id),
    provider: session.item.provider,
    itemId: session.item.id,
    cardId: session.item.card && session.item.card.id ? session.item.card.id : '',
    title: session.item.title,
    url: session.stream.url,
    streamId: session.stream.id,
    quality: session.stream.quality,
    voice: session.stream.voice,
    poster: session.item.poster,
    position: current,
    duration: duration
  })

  if (final) store.diagPush('history', 'сохранён прогресс ' + util.hms(current) + ' / ' + util.hms(duration))
}

function finalize(reason) {
  if (!session) return

  var current = session

  session = null

  var elapsed = Math.round(util.now() - current.startedAt)

  if (!current.firstFrame) {
    store.statsFailure(current.stream, elapsed)
    store.diagPush('error', 'воспроизведение не началось: ' + current.item.title + ' (' + reason + ')')
  }

  current.current = current.current || 0

  if (current.current > 0) {
    var video_element = video()

    if (video_element && video_element.currentTime > current.current) current.current = video_element.currentTime
    if (video_element && video_element.duration && !current.duration) current.duration = video_element.duration
  }

  saveHistory(true)

  if (current.firstFrame) {
    store.diagPush('play', 'остановлено на ' + util.hms(current.current) + ' (' + reason + ')')
  }
}

function hook() {
  if (hooked) return
  hooked = true

  try {
    if (window.Lampa && window.Lampa.PlayerVideo && window.Lampa.PlayerVideo.listener) {
      window.Lampa.PlayerVideo.listener.follow('timeupdate', function (event) {
        if (!session || !event) return

        session.current = Number(event.current) || 0
        session.duration = Number(event.duration) || 0

        if (!session.firstFrame && session.current > 0.5) {
          session.firstFrame = true

          var ms = Math.round(util.now() - session.startedAt)

          store.setTiming({
            ms: ms,
            at: new Date().toISOString(),
            title: session.item.title,
            provider: session.item.provider,
            itemId: session.item.id,
            quality: session.stream.quality,
            url: session.stream.url
          })

          store.statsSuccess(session.stream, ms)
          store.diagPush('play', session.item.title + ': первый кадр за ' + util.humanMs(ms) + ' (' + session.stream.provider + '/' + session.stream.quality + ')')
        }

        var stamp = Date.now()

        if (stamp - session.lastSave > 5000) {
          session.lastSave = stamp
          saveHistory(false)
        }
      })

      window.Lampa.PlayerVideo.listener.follow('videosize', function (event) {
        if (!session || !event) return

        session.width = event.width || 0
        session.height = event.height || 0
      })

      window.Lampa.PlayerVideo.listener.follow('error', function (event) {
        if (!session) return

        lastError = event && event.error ? String(event.error) : 'Неизвестная ошибка плеера'

        store.statsFailure(session.stream, Math.round(util.now() - session.startedAt))
        store.diagPush('error', lastError + ' · ' + session.stream.provider + '/' + session.stream.quality)
      })

      window.Lampa.PlayerVideo.listener.follow('ended', function () {
        if (!session) return

        session.current = session.duration || session.current

        store.historyRemove(session.item.provider, session.item.id)
        store.diagPush('play', session.item.title + ': просмотр завершён')
        finalize('ended')
      })
    }

    if (window.Lampa && window.Lampa.Player && window.Lampa.Player.listener) {
      window.Lampa.Player.listener.follow('destroy', function () {
        finalize('player closed')
      })
    }
  }
  catch (e) {
    store.diagPush('error', 'не удалось подписаться на события плеера: ' + (e && e.message ? e.message : e))
  }
}

function buildQuality(streams) {
  return manifest.qualityMap(streams || [])
}

function resumeOf(item) {
  if (!store.saveProgressEnabled()) return null

  var entry = store.historyGet(item.provider, item.id)

  if (!entry) return null
  if (!entry.position || entry.position < 10) return null
  if (entry.duration && entry.position > entry.duration - 10) return null

  return entry
}

function resumeLabel(entry) {
  if (!entry) return ''

  var left = entry.duration > 0 ? Math.max(0, entry.duration - entry.position) : 0

  return 'Продолжить с ' + util.hms(entry.position) + (left ? ' · осталось ~' + util.humanDuration(left) : '')
}

function play(item, stream, options) {
  options = options || {}

  hook()

  if (!playerReady()) {
    notify('Плеер Lampa недоступен', 'error')
    return false
  }

  if (!item || !stream || !stream.url) {
    notify('Нет потока для воспроизведения', 'error')
    return false
  }

  finalize('new playback')

  var entry = resumeOf(item)
  var resume = options.resume === false ? 0 : (entry ? entry.position : 0)
  var card = options.card || item.card || null

  if (options.resume !== false && resume === 0 && store.autoContinueEnabled() && entry) resume = entry.position

  var data = {
    url: stream.url,
    title: item.title || 'TVSMART',
    quality: buildQuality(options.streams || [stream])
  }

  if (!data.quality) delete data.quality

  if (card && card.id) {
    data.card = card

    try {
      if (window.Lampa.Timeline && window.Lampa.Timeline.link) {
        data.timeline = window.Lampa.Timeline.link(card, item.season, item.episode) || {}
      }
    }
    catch (e) { /* ignore */ }
  }

  if (!data.timeline) data.timeline = {}

  if (resume > 0) data.timeline.time = resume

  if (util.isArray(stream.subtitles) && stream.subtitles.length) data.subtitles = stream.subtitles

  session = {
    item: item,
    stream: stream,
    card: card,
    startedAt: util.now(),
    gotFrame: false,
    firstFrame: false,
    current: 0,
    duration: Number(item.runtime) || 0,
    width: 0,
    height: 0,
    lastSave: 0
  }

  if (resume > 0) store.diagPush('play', item.title + ': продолжение с ' + util.hms(resume))

  try {
    window.Lampa.Player.play(data)

    notify('Запуск: ' + (item.title || 'видео') + ' · ' + (stream.quality || 'auto'), 'success')

    return true
  }
  catch (e) {
    lastError = e && e.message ? e.message : String(e)

    store.statsFailure(stream, 0)
    store.diagPush('error', 'ошибка запуска плеера: ' + lastError)
    notify('Не удалось открыть плеер: ' + lastError, 'error')

    session = null

    return false
  }
}

function state() {
  return {
    ready: playerReady(),
    active: !!session,
    session: session ? {
      title: session.item.title,
      provider: session.stream.provider,
      quality: session.stream.quality,
      current: Math.round(session.current),
      duration: Math.round(session.duration),
      width: session.width,
      height: session.height,
      firstFrame: session.firstFrame
    } : null,
    lastError: lastError
  }
}

module.exports = {
  hook: hook,
  play: play,
  resumeOf: resumeOf,
  resumeLabel: resumeLabel,
  state: state,
  playerReady: playerReady,
  buildQuality: buildQuality
}

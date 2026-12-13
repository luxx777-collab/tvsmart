/**
 * TVSMART Clips - просмотр.
 *
 * Запуск только через штатный плеер Lampa. Здесь же фиксируется доказательство
 * реального воспроизведения: mp4/hls, время до первого кадра, продвижение
 * currentTime и достижение пяти секунд. Вызов Player.play сам по себе ничего
 * не доказывает.
 */
'use strict'

var util = require('./core/util')
var store = require('./core/store')

var session = null
var hooked = false
var last = null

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

function notify(text, style) {
  try {
    if (window.Lampa && window.Lampa.Noty) window.Lampa.Noty.show(util.esc(text), { style: style || 'info', time: 4000 })
  }
  catch (e) { /* ignore */ }
}

function finish(reason) {
  if (!session) return

  var current = session

  session = null

  var elapsed = Math.round(util.now() - current.startedAt)

  current.position = current.position || 0

  var element = video()

  if (element && element.currentTime > current.position) current.position = element.currentTime
  if (element && element.duration && !current.duration) current.duration = element.duration

  last = {
    id: current.item.id,
    title: current.item.title,
    format: current.format,
    firstFrameMs: current.firstFrameMs,
    position: Math.round(current.position),
    duration: Math.round(current.duration),
    fiveSeconds: current.position >= 5,
    reason: reason,
    at: new Date().toISOString()
  }

  store.setProof(last)

  store.diagPush('play-end', current.item.title + ': ' + reason + ' @ ' + util.hms(current.position) +
    (current.firstFrameMs ? ', первый кадр ' + util.humanMs(current.firstFrameMs) : ', кадр не подтверждён'))

  if (!current.firstFrame) store.statBump('failures')
  else if (current.position >= 5) store.statBump('fiveSeconds')
}

function hook() {
  if (hooked) return

  hooked = true

  try {
    if (window.Lampa && window.Lampa.PlayerVideo && window.Lampa.PlayerVideo.listener) {
      window.Lampa.PlayerVideo.listener.follow('timeupdate', function (event) {
        if (!session || !event) return

        session.position = Number(event.current) || session.position
        session.duration = Number(event.duration) || session.duration

        if (!session.firstFrame && session.position > 0.25) {
          session.firstFrame = true
          session.firstFrameMs = Math.round(util.now() - session.startedAt)

          store.statBump('firstFrames')
          store.diagPush('play-start', session.item.title + ': первый кадр за ' + util.humanMs(session.firstFrameMs))
        }
      })

      window.Lampa.PlayerVideo.listener.follow('error', function (event) {
        if (!session) return

        var message = event && event.error ? String(event.error) : 'Неизвестная ошибка плеера'

        store.setLastError(message)
        store.diagPush('error', message + ' · ' + session.item.title)
      })
    }

    if (window.Lampa && window.Lampa.Player && window.Lampa.Player.listener) {
      window.Lampa.Player.listener.follow('destroy', function () { finish('плеер закрыт') })
    }
  }
  catch (e) {
    store.diagPush('error', 'подписка на плеер: ' + (e && e.message ? e.message : e))
  }
}

function open(item, options) {
  options = options || {}

  hook()

  if (!playerReady()) {
    notify('Плеер Lampa недоступен', 'error')
    return false
  }

  if (!item || !item.playback || !policy_allows(item)) {
    notify('Запись не прошла проверку допуска', 'error')
    return false
  }

  finish('новый запуск')

  var data = { title: item.title, url: item.playback.url }

  if (item.playback.format === 'hls') data.hls = true

  session = {
    item: item,
    format: item.playback.format,
    startedAt: util.now(),
    firstFrame: false,
    firstFrameMs: 0,
    position: 0,
    duration: Number(item.durationSec) || 0
  }

  try {
    window.Lampa.Player.play(data)

    store.statBump('plays')
    store.setLastItemId(item.id)
    store.diagPush('play', 'запуск ' + item.title + ' (' + item.playback.format + ')')

    notify('Запуск: ' + item.title, 'success')

    return true
  }
  catch (e) {
    var message = e && e.message ? e.message : String(e)

    store.setLastError(message)
    store.diagPush('error', 'ошибка плеера: ' + message)

    session = null

    notify('Не удалось открыть плеер: ' + message, 'error')

    return false
  }
}

/** Локальная копия проверки, чтобы не тянуть policy в этот модуль. */
function policy_allows(item) {
  return !!(item.playback && util.isHttps(item.playback.url) &&
    (item.playback.format === 'mp4' || item.playback.format === 'hls' || item.playback.format === 'dash'))
}

function active() {
  return !!session
}

function proof() {
  return last
}

function state() {
  return {
    ready: playerReady(),
    active: !!session,
    position: session ? Math.round(session.position) : 0,
    firstFrame: session ? session.firstFrame : false,
    last: last
  }
}

module.exports = {
  hook: hook,
  open: open,
  active: active,
  proof: proof,
  state: state,
  playerReady: playerReady
}

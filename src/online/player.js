/**
 * TVSMART Online - playback session and history.
 *
 * Playback itself is dispatcher-driven (see playback/native.js): a stream may
 * be a native MP4/HLS, an official embed or an external page. This module owns
 * what is common to all of them:
 *
 *  - the single `open()` entry point used by the whole UI;
 *  - a generation guard so a late provider response cannot open a player after
 *    the user already left the card (Ошибка 6);
 *  - time-to-first-frame measurement and per-stream statistics;
 *  - continue-watching progress in our own storage (plus Lampa's timeline).
 */
'use strict'

var util = require('./core/util')
var store = require('./core/store')
var capabilities = require('./core/capabilities')
var fallback = require('./core/fallback')
var runner = require('./playback/native')

var hooked = false
var session = null
var lastError = ''
var generation = 0

function playerReady() {
  return runner.playerReady()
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

/**
 * Generation guard used by the UI: every card interaction takes a token, and
 * a response that comes back after the user pressed Back is discarded.
 */
function nextGeneration() {
  generation++

  return generation
}

function isCurrent(token) {
  return !token || token === generation
}

/**
 * Invalidate every in-flight card interaction.
 *
 * Emits `onCancel` so a search pipeline can stop issuing provider requests
 * instead of finishing a search nobody will see (Этап 9, Этап 10 Ошибка 5.10).
 *
 * @param {function} listener optional extra callback
 */
function cancelAll(listener) {
  generation++

  if (util.isFunction(listener)) {
    try { listener(generation) }
    catch (e) { /* ignore */ }
  }

  if (util.isFunction(cancelListener)) {
    try { cancelListener(generation) }
    catch (e) { /* ignore */ }
  }

  return generation
}

var cancelListener = null

/**
 * Register the single cancellation listener used by the search UI.
 * @param {function} listener receives the new generation number
 */
function onCancel(listener) {
  cancelListener = util.isFunction(listener) ? listener : null

  return cancelListener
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
    streamId: session.stream.id,
    externalVideoId: session.stream.externalVideoId,
    editionId: session.stream.editionId,
    season: session.stream.season,
    episode: session.stream.episode,
    quality: session.stream.quality,
    voice: session.stream.voice,
    voiceId: session.stream.voiceId,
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

  if (current.mode === 'native' && !current.firstFrame) {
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
            host: util.hostOf(session.stream.url)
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

function buildQuality(streams, chosen) {
  return runner.buildQuality(streams, chosen)
}

function resumeOf(item) {
  return runner.resumeOf(item)
}

function nativePayload(item, stream, options) {
  return runner.nativePayload(item, stream, options)
}

function resumeLabel(entry) {
  if (!entry) return ''

  var left = entry.duration > 0 ? Math.max(0, entry.duration - entry.position) : 0

  return 'Продолжить с ' + util.hms(entry.position) + (left ? ' · осталось ~' + util.humanDuration(left) : '')
}

/**
 * The single entry point for playback from anywhere in the UI.
 *
 * @param {object} item
 * @param {object} stream
 * @param {object} options {streams, card, resume, token, force, onClose}
 * @returns {Promise<{ok, mode, reason}>}
 */
function open(item, stream, options) {
  options = options || {}

  hook()

  if (!item || !stream) {
    notify('Нет потока для воспроизведения', 'error')

    return Promise.resolve({ ok: false, mode: '', reason: 'Нет потока' })
  }

  // A response that arrives after the user left the card is dropped here.
  if (options.token && !isCurrent(options.token)) {
    store.diagPush('playback', 'устаревший запрос проигнорирован: ' + (item.title || ''))

    return Promise.resolve({ ok: false, mode: '', reason: 'Запрос отменён: пользователь вышел из карточки' })
  }

  finalize('new playback')

  // Refuse honestly before opening a player that would fail: an unsupported
  // codec is not something a retry or another source can fix in itself, and
  // the user deserves the reason instead of a black screen.
  var capability = capabilities.stream(stream)

  if (!capability.ok) {
    store.diagPush('playback', 'поток отклонён: ' + capability.reason + ' · ' + (item.title || ''))

    return Promise.resolve({ ok: false, mode: '', reason: capability.reason, unsupported: true })
  }

  var resumeEntry = options.resume === false ? null : resumeOf(item)
  var resume = resumeEntry ? resumeEntry.position : 0
  var mode = ''

  return runner.open(item, stream, {
    streams: options.streams || [stream],
    card: options.card || item.card || null,
    resume: options.resume !== false,
    force: options.force === true,
    token: options.token,
    onClose: options.onClose
  }).then(function (result) {
    mode = result.mode || ''

    if (!result.ok) {
      if (result.reason) notify(result.reason, 'error')

      return result
    }

    var resolved = result.stream || stream

    if (resume > 0) store.diagPush('play', item.title + ': продолжение с ' + util.hms(resume))

    // Only native playback can be measured through Lampa's video element.
    // The notification itself is already emitted by native.js, so it is not
    // duplicated here.
    if (mode === 'native_mp4' || mode === 'native_hls' || mode === 'native_dash') {
      session = {
        item: item,
        stream: resolved,
        card: options.card || item.card || null,
        mode: 'native',
        startedAt: util.now(),
        gotFrame: false,
        firstFrame: false,
        current: 0,
        duration: Number(item.runtime) || 0,
        width: 0,
        height: 0,
        lastSave: 0
      }
    }

    return result
  })
}

/**
 * Playback with bounded fallback.
 *
 * Same contract as open(), plus:
 *  - on a failure that is worth another source, the next stream of the same
 *    film is tried automatically, up to MAX_ATTEMPTS;
 *  - auth, blocked-embed and codec failures are never retried blindly;
 *  - the user's own Back (token invalidated) always stops the chain.
 *
 * @param {object} item
 * @param {Array} streams ranked streams, best first
 * @param {object} options {card, resume, token, onClose, maxAttempts}
 * @returns {Promise<{ok, mode, reason, attempts}>}
 */
function openWithFallback(item, streams, options) {
  options = options || {}

  var list = (streams || []).slice()
  var maxAttempts = Math.max(1, Math.min(3, Number(options.maxAttempts) || 3))
  var attempts = []
  var index = 0

  function step() {
    if (options.token && !isCurrent(options.token)) {
      return Promise.resolve({ ok: false, mode: '', reason: 'Запрос отменён: пользователь вышел из карточки', attempts: attempts, cancelled: true })
    }

    if (index >= list.length || index >= maxAttempts) {
      return Promise.resolve({
        ok: false,
        mode: '',
        reason: attempts.length ? attempts[attempts.length - 1].reason : 'Нет доступных источников',
        attempts: attempts
      })
    }

    var stream = list[index++]

    return open(item, stream, util.assign({}, options, { streams: list })).then(function (result) {
      attempts.push({
        provider: stream.provider,
        quality: stream.quality,
        ok: result.ok,
        reason: result.reason || ''
      })

      if (result.ok) return util.assign({}, result, { attempts: attempts })

      // An unsupported codec or a cancelled request must not silently switch to
      // another source; the user asked for this one or left the card.
      if (result.unsupported || result.cancelled) return util.assign({}, result, { attempts: attempts })

      var verdict = fallback.classify(result.reason)

      if (!verdict.retry && !verdict.resolveAgain) {
        return util.assign({}, result, { attempts: attempts, classified: verdict })
      }

      return step()
    })
  }

  return step()
}

/**
 * Backwards compatible wrapper: the old code called player.play(item, stream).
 * It now goes through the dispatcher, so embeds and external pages work too.
 */
function play(item, stream, options) {
  open(item, stream, options)

  return true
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
    embed: runner.embedOpen(),
    rutube: runner.rutubeOpen(),
    lastError: lastError
  }
}

module.exports = {
  hook: hook,
  open: open,
  play: play,
  resumeOf: resumeOf,
  resumeLabel: resumeLabel,
  state: state,
  playerReady: playerReady,
  buildQuality: buildQuality,
  nativePayload: nativePayload,
  nextGeneration: nextGeneration,
  isCurrent: isCurrent,
  cancelAll: cancelAll,
  onCancel: onCancel
}

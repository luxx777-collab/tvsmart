/**
 * TVSMART Online - native playback and the playback dispatcher.
 *
 * Native playback keeps using Lampa's own player (Lampa.Player.play) so the
 * user keeps the familiar controls, subtitles, timeline and quality panel.
 *
 * The dispatcher (`open`) is the only place that decides which component runs:
 *
 *   native_mp4 / native_hls / native_dash  -> Lampa.Player.play
 *   vk_embed / partner_embed               -> vk-embed.js (iframe layer)
 *   external                               -> external.js (official page)
 *
 * A failed dispatch never opens a second, unrelated player.
 *
 * NOTE ON MODULE GRAPH: this module must not require ../player.js. player.js
 * requires this file to dispatch playback, and a cycle would hand one of the
 * two a half-initialised exports object (which is exactly how
 * "player.play is not a function" happens). Everything native playback needs
 * is implemented here; player.js only records the session.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var resolver = require('../core/resolver')
var manifest = require('../core/manifest')
var storeModule = require('../core/store')
var router = require('./router')
var embed = require('./vk-embed')
var rutubeEmbed = require('./rutube-embed')
var external = require('./external')

function playerReady() {
  return !!(typeof window !== 'undefined' && window.Lampa && window.Lampa.Player &&
    util.isFunction(window.Lampa.Player.play))
}

function notify(message, style) {
  try {
    if (window.Lampa && window.Lampa.Noty) {
      window.Lampa.Noty.show(util.esc(message), { style: style || 'info', time: style === 'error' ? 6000 : 3500 })
    }
  }
  catch (e) { /* ignore */ }
}

function buildQuality(streams, chosen) {
  return manifest.qualityMap(streams || [], chosen)
}

function resumeOf(item) {
  if (!item || !store.saveProgressEnabled()) return null

  var entry = store.historyGet(item.provider, item.id)

  if (!entry) return null
  if (!entry.position || entry.position < 10) return null
  if (entry.duration && entry.position > entry.duration - 10) return null

  return entry
}

/**
 * Build the Lampa.Player.play payload.
 *
 * @param {object} item
 * @param {object} stream
 * @param {object} options {streams, card, resume}
 * @returns {{data:object, resume:number, card:object}}
 */
function nativePayload(item, stream, options) {
  options = options || {}

  var entry = options.resume === false ? null : resumeOf(item)
  var resume = options.resume === false ? 0 : (entry ? entry.position : 0)
  var card = options.card || (item && item.card) || null

  var data = {
    url: stream.url,
    title: (item && item.title) || 'TVSMART',
    quality: buildQuality(options.streams || [stream], stream)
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
  if (util.isObject(stream.headers) && Object.keys(stream.headers).length) data.headers = stream.headers

  return { data: data, resume: resume, card: card }
}

/**
 * Play a confirmed native stream through Lampa.
 */
function playNative(item, stream, options) {
  options = options || {}

  var info = router.classify(stream)

  if (!router.isNative(info.mode)) {
    return {
      ok: false,
      mode: info.mode,
      reason: 'Поток не является нативным: ' + info.reasons.join('; ')
    }
  }

  if (info.mode === router.MODES.NATIVE_DASH && !router.dashSupported()) {
    return {
      ok: false,
      mode: info.mode,
      reason: 'DASH не поддерживается этим устройством'
    }
  }

  if (!playerReady()) {
    return { ok: false, mode: info.mode, reason: 'Плеер Lampa недоступен' }
  }

  var payload = nativePayload(item, stream, options)

  try {
    window.Lampa.Player.play(payload.data)
  }
  catch (e) {
    storeModule.statsFailure(stream, 0)
    storeModule.diagPush('error', 'ошибка запуска плеера: ' + (e && e.message ? e.message : e))

    return { ok: false, mode: info.mode, reason: e && e.message ? e.message : String(e) }
  }

  return {
    ok: true,
    mode: info.mode,
    reason: '',
    resume: payload.resume,
    payload: payload.data
  }
}

/**
 * Open a stream through the correct playback component.
 *
 * @param {object} item
 * @param {object} stream
 * @param {object} options {streams, card, resume, force, token, onClose}
 * @returns {Promise<{ok, mode, reason, stream}>}
 */
function open(item, stream, options) {
  options = options || {}

  if (!stream) {
    return Promise.resolve({ ok: false, mode: '', reason: 'Поток не выбран' })
  }

  return resolver.resolve(stream, {
    force: options.force === true,
    token: options.token,
    item: item
  }).then(function (resolved) {
    var info = router.classify(resolved)

    if (router.isNative(info.mode)) {
      var result = playNative(item, resolved, options)

      store.diagPush('playback', 'режим ' + info.mode + ': ' + ((item && item.title) || '') +
        (result.ok ? '' : ' — ' + result.reason))

      if (result.ok) notify('Запуск: ' + ((item && item.title) || 'видео') + ' · ' + (resolved.quality || 'auto'), 'success')

      return util.assign({ stream: resolved }, result)
    }

    if (router.isEmbed(info.mode)) {
      // A RUTUBE record has its own player and its own message contract, so it
      // gets its own component. VK and partner embeds keep the shared layer.
      if (info.mode === router.MODES.RUTUBE_EMBED) {
        var history = resumeOf(item)
        var openedRutube = rutubeEmbed.open({
          url: resolved.embedUrl,
          pageUrl: resolved.pageUrl,
          title: item && item.title,
          item: item,
          stream: resolved,
          startTime: options.resume === false ? 0 : (history ? history.position : 0),
          onStarted: function () {
            store.diagPush('playback', 'RUTUBE начал воспроизведение: ' + ((item && item.title) || '') +
              (resolved.season ? ' S' + resolved.season + 'E' + resolved.episode : ''))
          },
          // RUTUBE reports its own position, so TVSMART can save real progress
          // for continue-watching instead of guessing from the duration.
          onClose: function (reason, state) {
            if (options.onClose) {
              try { options.onClose(reason, state && state.position) } catch (e) { /* ignore */ }
            }

            if (item && state && state.position > 10 && store.saveProgressEnabled()) {
              store.historySet({
                key: store.historyKey(item.provider, item.id),
                provider: item.provider,
                itemId: item.id,
                cardId: item.card && item.card.id ? item.card.id : '',
                title: item.title,
                streamId: resolved.id,
                externalVideoId: resolved.externalVideoId,
                editionId: resolved.editionId,
                season: resolved.season,
                episode: resolved.episode,
                quality: resolved.quality,
                voice: resolved.voice,
                voiceId: resolved.voiceId,
                poster: item.poster,
                position: state.position,
                duration: state.duration || resolved.duration || 0
              })

              store.diagPush('history', 'RUTUBE: прогресс ' + util.hms(state.position))
            }
          }
        })

        if (openedRutube) notify('RUTUBE: ' + ((item && item.title) || 'видео'))

        return {
          ok: openedRutube,
          mode: info.mode,
          stream: resolved,
          reason: openedRutube ? '' : 'Не удалось открыть официальный плеер RUTUBE'
        }
      }

      var opened = embed.open({
        url: resolved.embedUrl,
        pageUrl: resolved.pageUrl,
        title: item && item.title,
        item: item,
        stream: resolved,
        onClose: options.onClose
      })

      if (opened) notify('Официальный плеер: ' + ((item && item.title) || 'видео'))

      return {
        ok: opened,
        mode: info.mode,
        stream: resolved,
        reason: opened ? '' : 'Не удалось открыть официальный embed-плеер'
      }
    }

    var externalResult = external.play(resolved, item)

    return {
      ok: externalResult.ok,
      mode: router.MODES.EXTERNAL,
      stream: resolved,
      reason: externalResult.reason,
      via: externalResult.via
    }
  }).catch(function (error) {
    var message = error && error.message ? error.message : String(error)

    store.diagPush('error', 'воспроизведение: ' + message)

    return { ok: false, mode: '', reason: message }
  })
}

module.exports = {
  playerReady: playerReady,
  playNative: playNative,
  nativePayload: nativePayload,
  buildQuality: buildQuality,
  resumeOf: resumeOf,
  open: open,
  closeEmbed: embed.close,
  closeRutube: rutubeEmbed.close,
  embedOpen: embed.isOpen,
  rutubeOpen: rutubeEmbed.isOpen
}

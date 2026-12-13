/**
 * TVSMART Online - RUTUBE embed player.
 *
 * RUTUBE videos play in RUTUBE's own iframe (https://rutube.ru/play/embed/ID).
 * This module owns that iframe and nothing else:
 *
 *  - the iframe is created here, never handed to Lampa.Player.play as a file;
 *  - only rutube.ru origins are trusted (router + this module, defence in depth);
 *  - postMessage is accepted only from the iframe's origin and only for the
 *    message shapes RUTUBE documents (player:state / player:position / ended);
 *  - Back / Exit close the layer and remove the iframe, timers and listeners;
 *  - a resume position is sent through the official `startTime` parameter, not
 *    by seeking a cross-origin video element.
 *
 * RUTUBE shows its own advertising. TVSMART does not remove it, block it or
 * replace it with anything, and never treats it as TVSMART revenue.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var rutubeUrl = require('../core/rutube-url')
var router = require('./router')

var active = null

function layerId() {
  return 'tvsmart-rutube-layer'
}

function removeLayer() {
  try {
    var existing = document.getElementById(layerId())

    if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
  }
  catch (e) { /* ignore */ }
}

function originOf(url) {
  return rutubeUrl.originOf(url)
}

function css() {
  return [
    '.tvsmart-rutube{position:fixed;top:0;left:0;right:0;bottom:0;background:#000;z-index:99998;display:flex;flex-direction:column}',
    '.tvsmart-rutube__frame{flex:1 1 auto;border:0;width:100%;height:100%;background:#000}',
    '.tvsmart-rutube__bar{flex:0 0 auto;display:flex;align-items:center;gap:.8em;padding:.7em 1em;background:#0d0e11;color:#fff;font-size:1.05em}',
    '.tvsmart-rutube__title{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.tvsmart-rutube__hint{opacity:.75;font-size:.9em}',
    '.tvsmart-rutube__close{padding:.45em 1em;border-radius:.4em;background:#7C5CFC;color:#fff;cursor:pointer}',
    '.tvsmart-rutube__close.focus{background:#37D6C0;color:#06231f}'
  ].join('')
}

function injectCss() {
  try {
    if (document.getElementById('tvsmart-rutube-css')) return

    var style = document.createElement('style')

    style.id = 'tvsmart-rutube-css'
    style.appendChild(document.createTextNode(css()))
    document.head.appendChild(style)
  }
  catch (e) { /* ignore */ }
}

/**
 * Recognise RUTUBE's real player messages.
 *
 * Captured from rutube.ru/play/embed/<id> in Chromium on 2026-12-13. RUTUBE
 * posts a JSON *string* on every event, with these observed types (not a
 * guess - this is the actual contract):
 *
 *   player:init / player:ready / player:canPlay
 *   player:durationChange   data.duration
 *   player:currentTime      data.time, data.currentTime, data.duration
 *   player:changeState      data.state, data.status, data.isPlaying
 *   player:currentQuality   data.quality.height
 *   player:qualityList      data.list
 *   player:playStart / player:playComplete
 *   player:advertStart / player:advertEnd
 *   player:error
 *
 * Unknown shapes are ignored: a cross-origin page must not be able to trigger
 * arbitrary behaviour just by posting a message.
 */
function readMessage(data) {
  if (!data) return null

  var payload = data

  if (typeof data === 'string') {
    // RUTUBE posts a JSON string; parse defensively.
    try { payload = JSON.parse(data) } catch (e) { return null }
  }

  if (!payload || typeof payload !== 'object') return null

  var type = String(payload.type || payload.event || '').toLowerCase()
  var value = payload.data

  if (!type) return null

  // Strip the documented "player:" prefix once.
  if (type.indexOf('player:') === 0) type = type.slice(7)

  if (type === 'currenttime' || type === 'position') {
    var time = value && (value.currentTime !== undefined ? value.currentTime : (value.time !== undefined ? value.time : value.position))
    var duration = value && value.duration !== undefined ? Number(value.duration) || 0 : 0

    return { kind: 'position', time: Number(time) || 0, duration: duration }
  }

  if (type === 'durationchange' || type === 'duration') {
    var total = value && (value.duration !== undefined ? value.duration : value.time)

    return { kind: 'duration', duration: Number(total) || 0 }
  }

  if (type === 'changestate' || type === 'state') {
    var state = value && (value.state || value.status || (typeof value === 'string' ? value : ''))
    var playing = value && typeof value.isPlaying === 'boolean' ? value.isPlaying : null

    return { kind: 'state', state: String(state || '').toLowerCase(), playing: playing }
  }

  if (type === 'playstart' || type === 'canplay') return { kind: 'started' }

  if (type === 'playcomplete' || type === 'end' || type === 'ended' || type === 'complete') {
    return { kind: 'ended' }
  }

  if (type === 'advertstart' || type === 'adstart') return { kind: 'ad', active: true }
  if (type === 'advertend' || type === 'adend') return { kind: 'ad', active: false }

  if (type === 'currentquality') {
    var height = value && value.quality && Number(value.quality.height)

    return { kind: 'quality', height: height || 0, auto: !!(value && value.quality && value.quality.isAutoQuality) }
  }

  if (type === 'qualitylist') {
    return { kind: 'qualities', heights: (value && value.list) || [] }
  }

  if (type === 'error') {
    return { kind: 'error', detail: typeof value === 'string' ? value : ((value && value.message) || 'ошибка плеера RUTUBE') }
  }

  if (type === 'closed' || type === 'close') return { kind: 'close' }

  return null
}

function close(reason) {
  if (!active) return false

  var session = active

  active = null

  try {
    if (session.onMessage) window.removeEventListener('message', session.onMessage)
  }
  catch (e) { /* ignore */ }

  try {
    if (session.onKey) document.removeEventListener('keydown', session.onKey, true)
  }
  catch (e) { /* ignore */ }

  try {
    if (session.frame) session.frame.src = 'about:blank'
  }
  catch (e) { /* ignore */ }

  removeLayer()

  try {
    document.body.classList.remove('tvsmart-rutube-open')
    if (window.Lampa && window.Lampa.Controller && util.isFunction(window.Lampa.Controller.toggle)) {
      window.Lampa.Controller.toggle('content')
    }
  }
  catch (e) { /* ignore */ }

  // Keep the last known position so the next open can resume through the
  // official startTime parameter.
  if (session.onClose) {
    try {
      session.onClose(reason || 'user', {
        position: session.position || 0,
        duration: session.duration || 0
      })
    }
    catch (e) { /* ignore */ }
  }

  store.diagPush('playback', 'RUTUBE закрыт: ' + (reason || 'user'))

  return true
}

/**
 * Open the official RUTUBE player.
 *
 * @param {object} options
 * @param {string} options.url embed URL (or page URL)
 * @param {string} options.title
 * @param {object} options.item
 * @param {object} options.stream
 * @param {number} options.startTime seconds to resume from
 * @param {function} options.onClose (reason, {position, duration})
 * @returns {boolean}
 */
function open(options) {
  options = options || {}

  var parsed = rutubeUrl.parse(options.url || options.pageUrl || '')

  if (!parsed) {
    store.diagPush('error', 'RUTUBE: не удалось разобрать адрес записи')
    return false
  }

  var startTime = Math.max(0, Math.round(Number(options.startTime) || 0))
  var url = rutubeUrl.embedUrl(parsed.video_id)

  if (startTime > 5) url += (url.indexOf('?') > -1 ? '&' : '?') + 'startTime=' + startTime

  if (!router.isTrustedEmbed(url)) {
    store.diagPush('error', 'RUTUBE: домен не входит в список доверенных: ' + util.hostOf(url))
    return false
  }

  if (typeof document === 'undefined' || !document.body) return false

  close('replaced')

  injectCss()
  removeLayer()

  var origin = originOf(url)
  var layer = document.createElement('div')

  layer.id = layerId()
  layer.className = 'tvsmart-rutube'

  var bar = document.createElement('div')
  bar.className = 'tvsmart-rutube__bar'

  var title = document.createElement('div')
  title.className = 'tvsmart-rutube__title'
  title.appendChild(document.createTextNode((options.title || 'Видео') + ' · RUTUBE'))

  var hint = document.createElement('div')
  hint.className = 'tvsmart-rutube__hint'
  hint.appendChild(document.createTextNode('Назад — закрыть'))

  var button = document.createElement('div')
  button.className = 'tvsmart-rutube__close selector focus'
  button.setAttribute('tabindex', '0')
  button.appendChild(document.createTextNode('Закрыть'))

  var frame = document.createElement('iframe')

  frame.className = 'tvsmart-rutube__frame'
  frame.setAttribute('allow', 'autoplay; encrypted-media; fullscreen; picture-in-picture')
  frame.setAttribute('allowfullscreen', 'true')
  frame.setAttribute('referrerpolicy', 'origin')
  frame.setAttribute('title', options.title || 'RUTUBE')

  if (options.sandbox !== false) {
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-forms allow-popups')
  }

  bar.appendChild(title)
  bar.appendChild(hint)
  bar.appendChild(button)
  layer.appendChild(frame)
  layer.appendChild(bar)
  document.body.appendChild(layer)
  document.body.classList.add('tvsmart-rutube-open')

  var session = {
    url: url,
    origin: origin,
    title: options.title || '',
    videoId: parsed.video_id,
    item: options.item || null,
    stream: options.stream || null,
    frame: frame,
    openedAt: Date.now(),
    position: 0,
    duration: 0,
    height: 0,
    qualities: [],
    playing: false,
    started: false,
    inAd: false,
    onStarted: options.onStarted,
    onClose: options.onClose
  }

  session.onMessage = function (event) {
    if (!active) return
    if (!event || !event.origin) return

    // Only RUTUBE's own origin may drive this player.
    if (!origin || event.origin !== origin) return

    var message = readMessage(event.data)

    if (!message) return

    if (message.kind === 'started') {
      session.started = true
      if (session.onStarted) {
        try { session.onStarted() } catch (e) { /* ignore */ }
      }
      return
    }

    if (message.kind === 'position') {
      // Never let an advertising interval overwrite the film position.
      if (!session.inAd) session.position = message.time
      if (message.duration && !session.duration) session.duration = message.duration
      return
    }

    if (message.kind === 'duration') {
      if (message.duration) session.duration = message.duration
      return
    }

    if (message.kind === 'state') {
      if (message.state === 'playing' || message.playing === true) session.playing = true
      if (message.state === 'paused' || message.playing === false) session.playing = false
      return
    }

    if (message.kind === 'ad') {
      session.inAd = message.active === true
      return
    }

    if (message.kind === 'quality') {
      session.height = message.height || session.height
      return
    }

    if (message.kind === 'qualities') {
      session.qualities = message.heights || session.qualities
      return
    }

    if (message.kind === 'ended') {
      close('ended')
      return
    }

    if (message.kind === 'error') {
      store.diagPush('error', 'RUTUBE: ' + message.detail)
      return
    }

    if (message.kind === 'close') close('player')
  }

  session.onKey = function (event) {
    if (!active) return

    var key = event && event.keyCode

    if (key === 27 || key === 8 || key === 461 || key === 10009 || key === 179) {
      event.preventDefault()
      event.stopPropagation()
      close('back')

      return
    }
  }

  window.addEventListener('message', session.onMessage, false)
  document.addEventListener('keydown', session.onKey, true)

  try {
    if (window.Lampa && window.Lampa.Controller && util.isFunction(window.Lampa.Controller.toggle)) {
      window.Lampa.Controller.toggle('tvsmart-rutube')
    }
  }
  catch (e) { /* ignore */ }

  button.addEventListener('click', function () { close('button') })

  frame.src = url

  active = session

  store.diagPush('playback', 'RUTUBE открыт: ' + parsed.video_id + (startTime > 5 ? ' · с ' + util.hms(startTime) : ''))

  return true
}

function isOpen() {
  return !!active
}

function state() {
  if (!active) return { open: false }

  return {
    open: true,
    url: active.url,
    origin: active.origin,
    title: active.title,
    videoId: active.videoId,
    position: active.position,
    duration: active.duration,
    since: active.openedAt,
    elapsed: Date.now() - active.openedAt
  }
}

module.exports = {
  open: open,
  close: close,
  isOpen: isOpen,
  state: state,
  layerId: layerId,
  readMessage: readMessage
}

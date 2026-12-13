/**
 * TVSMART Online - shared helpers.
 *
 * Everything here is ES5 syntax on purpose: the bundle must run on old TV
 * browsers without a transpiler. Promises are used only because Lampa itself
 * requires them (its API layer is promise based).
 */
'use strict'

function isArray(value) {
  return Object.prototype.toString.call(value) === '[object Array]'
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !isArray(value)
}

function isFunction(value) {
  return typeof value === 'function'
}

function clone(value) {
  if (!value || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

function assign(target) {
  var i, key, source

  target = target || {}

  for (i = 1; i < arguments.length; i++) {
    source = arguments[i]

    if (!source) continue

    for (key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key]
    }
  }

  return target
}

function clamp(value, min, max) {
  value = Number(value)

  if (isNaN(value)) value = min

  return Math.max(min, Math.min(max, value))
}

function esc(value) {
  if (value === null || typeof value === 'undefined' || value === '') return ''

  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function text(value, fallback) {
  if (value === null || typeof value === 'undefined' || value === '') return fallback || 'Нет данных'
  return esc(value)
}

function now() {
  return (typeof performance !== 'undefined' && performance && performance.now) ? performance.now() : Date.now()
}

function pad(value) {
  return value < 10 ? '0' + value : String(value)
}

function hms(seconds) {
  seconds = Math.max(0, Math.round(Number(seconds) || 0))

  var hours = Math.floor(seconds / 3600)
  var minutes = Math.floor((seconds % 3600) / 60)
  var secs = seconds % 60

  if (hours > 0) return hours + ':' + pad(minutes) + ':' + pad(secs)

  return minutes + ':' + pad(secs)
}

function humanDuration(seconds) {
  seconds = Math.round(Number(seconds) || 0)

  if (seconds <= 0) return ''

  if (seconds < 3600) return Math.round(seconds / 60) + ' мин'

  var hours = Math.floor(seconds / 3600)
  var minutes = Math.round((seconds % 3600) / 60)

  return hours + ' ч ' + (minutes ? minutes + ' мин' : '')
}

function humanMs(ms) {
  ms = Math.round(Number(ms) || 0)

  if (ms < 1000) return ms + ' мс'

  return (ms / 1000).toFixed(1) + ' с'
}

function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\u0451/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

function hostOf(url) {
  var match = String(url || '').match(/^https?:\/\/([^\/?#]+)/i)
  return match ? match[1] : ''
}

function isHttps(url) {
  return /^https:\/\//i.test(String(url || ''))
}

/**
 * URL with credentials and every query/fragment parameter removed.
 *
 * Signed media links (and the CDN tokens inside them) are short-lived secrets.
 * They belong in the cache, never in history, diagnostics or error text.
 */
function safeUrl(url) {
  var text = String(url || '')

  if (!text) return ''

  try {
    var match = text.match(/^([a-z][a-z0-9+.-]*:\/\/[^\/?#]+)([^?#]*)/i)

    if (match) return (match[1] + match[2]).slice(0, 300)
  }
  catch (e) { /* ignore */ }

  return text.split('#')[0].split('?')[0].slice(0, 300)
}

// Only mask things that actually look like a secret assignment, so ordinary
// words ("key", "hash") in a message are not mangled.
var SECRET_PARAM = /(^|[\s?&;,("'])((?:access_token|token|sig|signature|expires|expire|hdnts|policy|jwt|auth|session)=)([^&\s"'<>]*)/gi
var BEARER = /(^|[\s("'])(bearer\s+)([^\s"'<>]+)/gi

/**
 * Remove URLs, query strings and token values from free-form text before it
 * reaches history, diagnostics or a user-visible error.
 */
function redact(value) {
  var text = String(value === null || typeof value === 'undefined' ? '' : value)

  if (!text) return ''

  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, function (url) { return safeUrl(url) })
    .replace(SECRET_PARAM, function (whole, lead, name) { return lead + name + '***' })
    .replace(BEARER, function (whole, lead, word) { return lead + word + '***' })
    .slice(0, 600)
}

function extensionOf(url) {
  var clean = String(url || '').split('?')[0].split('#')[0]
  var match = clean.match(/\.([a-z0-9]+)$/i)
  return match ? match[1].toLowerCase() : ''
}

function qualityRank(label) {
  var value = String(label || '').toLowerCase()
  var height = 0

  var match = value.match(/(\d{3,4})/)

  if (match) height = parseInt(match[1], 10)

  if (!height) {
    if (value.indexOf('4k') > -1 || value.indexOf('2160') > -1) height = 2160
    else if (value.indexOf('2k') > -1) height = 1080
    else if (value.indexOf('fhd') > -1 || value.indexOf('full hd') > -1 || value.indexOf('fullhd') > -1) height = 1080
    else if (value.indexOf('hd') > -1) height = 720
    else if (value.indexOf('sd') > -1) height = 480
  }

  return height
}

function qualityLabel(height) {
  height = parseInt(height, 10) || 0

  if (height >= 2000) return '2160p'
  if (height >= 1000) return '1080p'
  if (height >= 700) return '720p'
  if (height >= 460) return '480p'
  if (height >= 340) return '360p'
  if (height >= 220) return '240p'
  if (height > 0) return height + 'p'

  return 'auto'
}

function qualityText(label) {
  var value = String(label || '').toLowerCase()

  if (value === '2160p') return '4K'
  if (value === '1080p') return 'Full HD'
  if (value === '720p') return 'HD'
  if (value === 'auto') return 'Авто'

  return label || 'Нет данных'
}

function guessType(url) {
  var ext = extensionOf(url)

  if (ext === 'm3u8') return 'hls'
  if (ext === 'mpd') return 'dash'

  return 'mp4'
}

function basename(url) {
  var clean = String(url || '').split('?')[0].split('#')[0]
  var parts = clean.split('/')
  var name = parts[parts.length - 1] || ''

  try {
    name = decodeURIComponent(name)
  }
  catch (e) { /* ignore malformed sequences */ }

  return name
}

function titleFromUrl(url) {
  var name = basename(url).replace(/\.[a-z0-9]+$/i, '').replace(/[_+]+/g, ' ')

  name = name.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').slice(0, 90)

  return name || 'Прямая ссылка'
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, Math.max(0, Math.min(ms, 5000)))
  })
}

module.exports = {
  isArray: isArray,
  isObject: isObject,
  isFunction: isFunction,
  clone: clone,
  assign: assign,
  clamp: clamp,
  esc: esc,
  text: text,
  now: now,
  pad: pad,
  hms: hms,
  humanDuration: humanDuration,
  humanMs: humanMs,
  normalizeTitle: normalizeTitle,
  hostOf: hostOf,
  isHttps: isHttps,
  safeUrl: safeUrl,
  redact: redact,
  extensionOf: extensionOf,
  qualityRank: qualityRank,
  qualityLabel: qualityLabel,
  qualityText: qualityText,
  guessType: guessType,
  basename: basename,
  titleFromUrl: titleFromUrl,
  delay: delay
}

/**
 * TVSMART Clips - общие помощники (ES5).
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

function esc(value) {
  if (value === null || typeof value === 'undefined' || value === '') return ''

  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function now() {
  return (typeof performance !== 'undefined' && performance && performance.now) ? performance.now() : Date.now()
}

function pad(value) {
  return value < 10 ? '0' + value : String(value)
}

function hms(seconds) {
  seconds = Math.max(0, Math.round(Number(seconds) || 0))

  var h = Math.floor(seconds / 3600)
  var m = Math.floor((seconds % 3600) / 60)
  var s = seconds % 60

  if (h > 0) return h + ':' + pad(m) + ':' + pad(s)

  return m + ':' + pad(s)
}

function humanDuration(seconds) {
  seconds = Math.round(Number(seconds) || 0)

  if (seconds <= 0) return ''

  if (seconds < 3600) return Math.round(seconds / 60) + ' мин'

  return Math.floor(seconds / 3600) + ' ч ' + (Math.round((seconds % 3600) / 60) || '')
}

function humanMs(ms) {
  ms = Math.round(Number(ms) || 0)

  return ms < 1000 ? ms + ' мс' : (ms / 1000).toFixed(1) + ' с'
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

function extensionOf(url) {
  var clean = String(url || '').split('?')[0].split('#')[0]
  var match = clean.match(/\.([a-z0-9]+)$/i)

  return match ? match[1].toLowerCase() : ''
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

  try { name = decodeURIComponent(name) }
  catch (e) { /* malformed */ }

  return name
}

function titleFromUrl(url) {
  var name = basename(url).replace(/\.[a-z0-9]+$/i, '').replace(/[_+]+/g, ' ')

  name = name.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').slice(0, 90)

  return name || 'Своя ссылка'
}

function delay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, Math.min(ms, 5000))) })
}

module.exports = {
  isArray: isArray,
  isObject: isObject,
  isFunction: isFunction,
  assign: assign,
  esc: esc,
  now: now,
  pad: pad,
  hms: hms,
  humanDuration: humanDuration,
  humanMs: humanMs,
  normalizeTitle: normalizeTitle,
  hostOf: hostOf,
  isHttps: isHttps,
  extensionOf: extensionOf,
  guessType: guessType,
  basename: basename,
  titleFromUrl: titleFromUrl,
  delay: delay
}

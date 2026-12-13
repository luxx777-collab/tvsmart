/**
 * TVSMART Online - embed player (VK and licensed partners).
 *
 * Some official videos can only be watched in their own player. That is a
 * different playback type than a native MP4, so it gets its own component:
 *
 *  - an iframe inside a full-screen layer, sandboxed to what the player needs;
 *  - only trusted hosts are accepted (router.classify already checks, this
 *    module checks again - defence in depth);
 *  - messages are accepted only from the embed origin;
 *  - Back / Exit / OK are handled by the layer, not by the host page;
 *  - closing removes the iframe, listeners and layer so nothing plays in the
 *    background.
 *
 * There is deliberately no ad injection and no attempt to read the iframe
 * content: cross-origin players stay cross-origin.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var router = require('./router')

var active = null

function layerId() {
  return 'tvsmart-embed-layer'
}

function removeLayer() {
  try {
    var existing = document.getElementById(layerId())

    if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
  }
  catch (e) { /* ignore */ }
}

function originOf(url) {
  try {
    var parsed = new URL(url)

    return parsed.protocol + '//' + parsed.host
  }
  catch (e) {
    return ''
  }
}

function css() {
  return [
    '.tvsmart-embed{position:fixed;top:0;left:0;right:0;bottom:0;background:#000;z-index:99999;display:flex;flex-direction:column}',
    '.tvsmart-embed__frame{flex:1 1 auto;border:0;width:100%;height:100%;background:#000}',
    '.tvsmart-embed__bar{flex:0 0 auto;display:flex;align-items:center;gap:.8em;padding:.7em 1em;background:#0d0e11;color:#fff;font-size:1.05em}',
    '.tvsmart-embed__title{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.tvsmart-embed__hint{opacity:.75;font-size:.9em}',
    '.tvsmart-embed__close{padding:.45em 1em;border-radius:.4em;background:#7C5CFC;color:#fff;cursor:pointer}',
    '.tvsmart-embed__close.focus{background:#37D6C0;color:#06231f}'
  ].join('')
}

function injectCss() {
  try {
    if (document.getElementById('tvsmart-embed-css')) return

    var style = document.createElement('style')

    style.id = 'tvsmart-embed-css'
    style.appendChild(document.createTextNode(css()))
    document.head.appendChild(style)
  }
  catch (e) { /* ignore */ }
}

/**
 * Close the embed player, remove all resources and report the reason once.
 */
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
    if (session.frame) {
      // Navigating away stops network activity immediately; removing the node
      // alone can leave a suspended player running on some TV browsers.
      session.frame.src = 'about:blank'
    }
  }
  catch (e) { /* ignore */ }

  removeLayer()

  try {
    document.body.classList.remove('tvsmart-embed-open')
    if (window.Lampa && window.Lampa.Controller && util.isFunction(window.Lampa.Controller.toggle)) {
      window.Lampa.Controller.toggle('content')
    }
  }
  catch (e) { /* ignore */ }

  store.diagPush('playback', 'embed закрыт: ' + (reason || 'user'))

  if (util.isFunction(session.onClose)) {
    try { session.onClose(reason || 'user') }
    catch (e) { /* ignore */ }
  }

  return true
}

/**
 * Open an official embed player.
 *
 * @param {object} options
 * @param {string} options.url embed URL
 * @param {string} options.title film title
 * @param {object} options.stream stream (for diagnostics)
 * @param {object} options.item item
 * @param {function} options.onClose
 * @param {function} options.onExit optional external fallback (page URL)
 * @returns {boolean}
 */
function open(options) {
  options = options || {}

  var url = String(options.url || '')
  var page = String(options.pageUrl || options.page_url || '')

  if (!url) {
    store.diagPush('error', 'embed: пустой адрес')
    return false
  }

  if (!router.isTrustedEmbed(url)) {
    store.diagPush('error', 'embed: недоверенный домен ' + util.hostOf(url))
    return false
  }

  if (typeof document === 'undefined' || !document.body) return false

  close('replaced')

  injectCss()
  removeLayer()

  var origin = originOf(url)
  var layer = document.createElement('div')

  layer.id = layerId()
  layer.className = 'tvsmart-embed'

  var bar = document.createElement('div')
  bar.className = 'tvsmart-embed__bar'

  var title = document.createElement('div')
  title.className = 'tvsmart-embed__title'
  title.appendChild(document.createTextNode((options.title || 'Видео') + ' · официальный плеер'))

  var hint = document.createElement('div')
  hint.className = 'tvsmart-embed__hint'
  hint.appendChild(document.createTextNode('Назад — закрыть'))

  var button = document.createElement('div')
  button.className = 'tvsmart-embed__close selector focus'
  button.setAttribute('tabindex', '0')
  button.appendChild(document.createTextNode('Закрыть'))

  var frame = document.createElement('iframe')

  frame.className = 'tvsmart-embed__frame'
  frame.setAttribute('allow', 'autoplay; encrypted-media; fullscreen; picture-in-picture')
  frame.setAttribute('allowfullscreen', 'true')
  frame.setAttribute('referrerpolicy', 'origin')
  frame.setAttribute('title', options.title || 'TVSMART embed')

  if (options.sandbox !== false) {
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-forms allow-popups')
  }

  bar.appendChild(title)
  bar.appendChild(hint)
  bar.appendChild(button)
  layer.appendChild(frame)
  layer.appendChild(bar)
  document.body.appendChild(layer)
  document.body.classList.add('tvsmart-embed-open')

  frame.src = url

  var session = {
    url: url,
    origin: origin,
    title: options.title || '',
    stream: options.stream || null,
    item: options.item || null,
    frame: frame,
    openedAt: Date.now(),
    onClose: options.onClose,
    onExit: options.onExit
  }

  session.onMessage = function (event) {
    if (!active) return
    if (!event || !event.origin) return

    // Only the embed's own origin is trusted. A message from anything else is
    // ignored instead of being interpreted as a player command.
    if (origin && event.origin !== origin) return

    var data = event.data

    if (!data) return

    var type = typeof data === 'string' ? data : (data.type || data.event || '')

    if (type === 'closed' || type === 'close' || type === 'video:close') close('player')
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

    if (key === 13 || key === 415) {
      // OK/Enter on an iframe cannot be forwarded into a cross-origin player;
      // closing is the only honest action for the layer itself.
      event.preventDefault()
      close('ok')
    }
  }

  window.addEventListener('message', session.onMessage, false)
  document.addEventListener('keydown', session.onKey, true)

  try {
    if (window.Lampa && window.Lampa.Controller && util.isFunction(window.Lampa.Controller.toggle)) {
      window.Lampa.Controller.toggle('tvsmart-embed')
    }
  }
  catch (e) { /* ignore */ }

  button.addEventListener('click', function () { close('button') })

  active = session

  store.diagPush('playback', 'embed открыт: ' + util.hostOf(url) + (page ? ' · ' + util.hostOf(page) : ''))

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
    since: active.openedAt,
    elapsed: Date.now() - active.openedAt
  }
}

module.exports = {
  open: open,
  close: close,
  isOpen: isOpen,
  state: state,
  layerId: layerId
}

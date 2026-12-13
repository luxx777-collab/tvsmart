/**
 * TVSMART Online - plugin entry point.
 *
 * Bundled into /online.js by tools/build.js. The bundle is a standalone
 * installable Lampa plugin: no build step is required from the user.
 *
 * Global guard: window.tvsmart_online_ready
 */
'use strict'

var VERSION = '1.2.0'
var LOG = '[TVSMART Online]'

var ui = require('./ui')
var store = require('./core/store')
var providers = require('./providers/index')

var ALREADY_READY = !!(typeof window !== 'undefined' && window.tvsmart_online_ready)

function log() {
  try {
    var args = Array.prototype.slice.call(arguments)

    args.unshift(LOG)
    console.log.apply(console, args)
  }
  catch (e) { /* ignore */ }
}

function init() {
  if (window.tvsmart_online_ready) return

  try {
    ui.init({ version: VERSION })

    window.tvsmart_online_ready = true
    window.tvsmart_online_loading = false

    log('initialized v' + VERSION + ', app ' + (window.Lampa && window.Lampa.Manifest ? window.Lampa.Manifest.app_version : '?'))
  }
  catch (e) {
    window.tvsmart_online_ready = true
    window.tvsmart_online_loading = false

    try {
      store.diagPush('error', 'инициализация: ' + (e && e.message ? e.message : e))
    }
    catch (ignore) { /* ignore */ }

    log('init failed', e && e.message ? e.message : e)
  }
}

function boot() {
  if (ALREADY_READY) return

  if (!window.Lampa) {
    log('window.Lampa is not available, plugin will not start')
    return
  }

  if (!window.Lampa.Listener) {
    log('Lampa.Listener is not available, plugin will not start')
    return
  }

  if (window.appready) init()
  else {
    window.Lampa.Listener.follow('app', function (event) {
      if (event && event.type === 'ready') init()
    })
  }
}

boot()

module.exports = {
  version: VERSION,
  init: init,
  ui: ui,
  providers: providers
}

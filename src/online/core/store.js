/**
 * TVSMART Online - storage.
 *
 * All keys live under the tvsmart_online_ prefix so the plugin never collides
 * with Lampa or with other plugins. History, statistics and diagnostics are
 * stored by the plugin itself (Lampa's timeline is used in addition, not
 * instead of, our own data - it changes between Lampa versions).
 */
'use strict'

var util = require('./util')

var PREFIX = 'tvsmart_online_'
var MAX_DIAG = 60
var MAX_HISTORY = 100

var memory = {}

function hasLampaStorage() {
  return typeof window !== 'undefined' && window.Lampa && window.Lampa.Storage &&
    util.isFunction(window.Lampa.Storage.get) && util.isFunction(window.Lampa.Storage.set)
}

function rawGet(key, fallback) {
  var value

  try {
    if (hasLampaStorage()) value = window.Lampa.Storage.get(PREFIX + key, fallback)
    else if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem(PREFIX + key)
      value = raw === null ? fallback : JSON.parse(raw)
    }
    else value = memory[PREFIX + key]
  }
  catch (e) {
    value = undefined
  }

  if (typeof value === 'undefined' || value === null) return fallback

  return value
}

function rawSet(key, value) {
  try {
    if (hasLampaStorage()) window.Lampa.Storage.set(PREFIX + key, value)
    else if (typeof localStorage !== 'undefined') localStorage.setItem(PREFIX + key, JSON.stringify(value))
    else memory[PREFIX + key] = value

    return true
  }
  catch (e) {
    memory[PREFIX + key] = value
    return false
  }
}

function rawRemove(key) {
  try {
    if (hasLampaStorage()) window.Lampa.Storage.set(PREFIX + key, '')
    else if (typeof localStorage !== 'undefined') localStorage.removeItem(PREFIX + key)
    else delete memory[PREFIX + key]

    return true
  }
  catch (e) {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                           */
/* ------------------------------------------------------------------ */

function field(name) {
  try {
    if (window.Lampa && window.Lampa.Storage && window.Lampa.Storage.field) return window.Lampa.Storage.field(name)
    return rawGet(name.replace(PREFIX, ''), '')
  }
  catch (e) {
    return ''
  }
}

function setField(name, value) {
  try {
    if (window.Lampa && window.Lampa.Storage && util.isFunction(window.Lampa.Storage.set)) {
      window.Lampa.Storage.set(name, value)
      return true
    }

    return rawSet(name.replace(PREFIX, ''), value)
  }
  catch (e) {
    return false
  }
}

function flag(name, fallback) {
  var value = field(name)

  if (value === null || typeof value === 'undefined' || value === '') return fallback

  return value === true || value === 'true' || value === 1 || value === '1'
}

function choice(name, fallback) {
  var value = field(name)

  if (value === null || typeof value === 'undefined' || value === '') return fallback

  return String(value)
}

var SETTINGS = {
  enabled: 'tvsmart_online_enabled',
  cardButton: 'tvsmart_online_card',
  menuItem: 'tvsmart_online_menu',
  quality: 'tvsmart_online_quality',
  voice: 'tvsmart_online_voice',
  provider: 'tvsmart_online_provider',
  direct: 'tvsmart_online_direct',
  vkUrl: 'tvsmart_online_vk_url',
  lampac: 'tvsmart_online_lampac',
  autoSelect: 'tvsmart_online_auto_select',
  lastSuccess: 'tvsmart_online_last_success',
  saveProgress: 'tvsmart_online_save_progress',
  autoContinue: 'tvsmart_online_auto_continue',
  dataSaver: 'tvsmart_online_data_saver',
  timeout: 'tvsmart_online_timeout',
  diagnostics: 'tvsmart_online_diagnostics',
  concurrency: 'tvsmart_online_concurrency',
  showTests: 'tvsmart_online_show_tests'
}

var DATA_KEYS = ['diag', 'last_error', 'timing', 'attempts', 'history', 'stats', 'catalog_meta', 'clarifications']

function isEnabled() {
  return flag(SETTINGS.enabled, true)
}

function cardButtonEnabled() {
  return flag(SETTINGS.cardButton, true)
}

function menuItemEnabled() {
  return flag(SETTINGS.menuItem, false)
}

function preferredQuality() {
  return choice(SETTINGS.quality, 'best')
}

function preferredVoice() {
  return choice(SETTINGS.voice, 'any')
}

function preferredProvider() {
  return choice(SETTINGS.provider, 'auto')
}

function directUrl() {
  return String(field(SETTINGS.direct) || '').replace(/^\s+|\s+$/g, '')
}

function vkUrl() {
  return String(field(SETTINGS.vkUrl) || '').replace(/^\s+|\s+$/g, '')
}

function lampacUrl() {
  return String(field(SETTINGS.lampac) || '').replace(/^\s+|\s+$/g, '').replace(/\/+$/, '')
}

function autoSelectEnabled() {
  return flag(SETTINGS.autoSelect, true)
}

function lastSuccessEnabled() {
  return flag(SETTINGS.lastSuccess, true)
}

function saveProgressEnabled() {
  return flag(SETTINGS.saveProgress, true)
}

function autoContinueEnabled() {
  return flag(SETTINGS.autoContinue, false)
}

function dataSaverEnabled() {
  return flag(SETTINGS.dataSaver, false)
}

function diagnosticsEnabled() {
  return flag(SETTINGS.diagnostics, true)
}

/**
 * Diagnostic sources (demo clips, open test archives) are OFF by default for
 * ordinary movie search: they must never be mistaken for a real provider.
 * The user can turn them on explicitly for testing the player pipeline.
 */
function showTestSources() {
  return flag(SETTINGS.showTests, false)
}

/**
 * Request timeout from settings (seconds). Clamped to a sane 4..60 s range so
 * a typo in settings cannot freeze the UI or kill fast requests.
 */
function timeoutMs(fallback) {
  var seconds = parseInt(String(field(SETTINGS.timeout) || ''), 10)

  if (!seconds || isNaN(seconds)) seconds = Math.round((fallback || 12000) / 1000)

  return Math.max(4, Math.min(60, seconds)) * 1000
}

/**
 * How many provider requests may run at once.
 *
 * Default is 3 (Этап 9). Old TVs are offered 2, because four parallel network
 * requests on a 512 MB set can starve the decoder. Never below 1, never above 6:
 * more than that is indistinguishable from a small flood for a provider.
 */
function concurrency(defaultValue) {
  var value = parseInt(String(field(SETTINGS.concurrency) || ''), 10)

  if (!value || isNaN(value)) value = defaultValue || 3

  return Math.max(1, Math.min(6, value))
}

/**
 * A conservative value for devices that reported low memory.
 * @returns {number}
 */
function lowPower() {
  try {
    if (typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 2) return true
    if (typeof navigator !== 'undefined' && navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2) return true
  }
  catch (e) { /* ignore */ }

  return false
}

/**
 * Remove every TVSMART key (settings stay intact unless settingsToo is true).
 * Never touches Lampa's own storage: only our tvsmart_online_ prefix.
 */
function resetAll(settingsToo) {
  for (var i = 0; i < DATA_KEYS.length; i++) rawRemove(DATA_KEYS[i])

  if (settingsToo) {
    for (var key in SETTINGS) {
      if (Object.prototype.hasOwnProperty.call(SETTINGS, key)) rawRemove(String(SETTINGS[key]).replace(PREFIX, ''))
    }
  }
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                        */
/* ------------------------------------------------------------------ */

function diag() {
  var list = rawGet('diag', [])

  return util.isArray(list) ? list : []
}

function diagPush(type, message) {
  var text = util.redact(message)

  if (type === 'error') rawSet('last_error', { t: new Date().toISOString(), m: text })

  if (!diagnosticsEnabled()) return

  var list = diag()

  list.push({
    t: new Date().toISOString(),
    y: String(type),
    m: text
  })

  while (list.length > MAX_DIAG) list.shift()

  rawSet('diag', list)
}

function lastError() {
  var value = rawGet('last_error', null)

  return util.isObject(value) ? value : null
}

function timing() {
  var value = rawGet('timing', null)

  return util.isObject(value) ? value : null
}

function setTiming(data) {
  rawSet('timing', data)
}

function clearDiagnostics() {
  rawRemove('diag')
  rawRemove('last_error')
  rawRemove('timing')
  rawRemove('attempts')
  rawSet('diag', [])
}

function setAttempts(list) {
  rawSet('attempts', {
    at: new Date().toISOString(),
    list: list || []
  })
}

function attempts() {
  var value = rawGet('attempts', null)

  return util.isObject(value) ? value : null
}

/* ------------------------------------------------------------------ */
/* History (continue watching)                                        */
/* ------------------------------------------------------------------ */

function historyAll() {
  var value = rawGet('history', {})

  if (!util.isObject(value)) return {}

  return migrateHistory(value)
}

/**
 * Remove temporary URLs from history written by 1.1.0 and earlier.
 *
 * Those entries stored the full `url` of the stream that happened to play. That
 * could be a signed link with an access token. They are rewritten in place once:
 * the URL is dropped and the stable stream id is kept for future lookups.
 */
function migrateHistory(all) {
  var changed = false

  for (var key in all) {
    if (!Object.prototype.hasOwnProperty.call(all, key)) continue

    var entry = all[key]

    if (!util.isObject(entry) || !Object.prototype.hasOwnProperty.call(entry, 'url')) continue

    // The stream id is already stable; the URL was only ever a shortcut.
    delete entry.url

    changed = true
  }

  if (changed) {
    try { rawSet('history', all) }
    catch (e) { /* storage is read-only: the in-memory copy is still clean */ }
  }

  return all
}

function historyKey(provider, itemId) {
  return String(provider || 'unknown') + ':' + String(itemId || 'item')
}

function historyGet(provider, itemId) {
  var entry = historyAll()[historyKey(provider, itemId)]

  return util.isObject(entry) ? entry : null
}

function historySet(entry) {
  if (!entry || !entry.key) return

  var all = historyAll()

  // Never persist a temporary media URL: signed links expire and may contain a
  // token. The stable stream id is enough to find the same source again.
  all[entry.key] = {
    key: entry.key,
    provider: entry.provider || '',
    itemId: entry.itemId || '',
    cardId: entry.cardId || '',
    title: entry.title || '',
    streamId: entry.streamId || '',
    externalVideoId: entry.externalVideoId || '',
    editionId: entry.editionId || 'original',
    season: Number(entry.season) || 0,
    episode: Number(entry.episode) || 0,
    quality: entry.quality || '',
    voice: entry.voice || '',
    voiceId: entry.voiceId || '',
    poster: entry.poster || '',
    position: Math.max(0, Number(entry.position) || 0),
    duration: Math.max(0, Number(entry.duration) || 0),
    updated: new Date().toISOString()
  }

  var keys = []

  for (var key in all) {
    if (Object.prototype.hasOwnProperty.call(all, key)) keys.push(key)
  }

  if (keys.length > MAX_HISTORY) {
    keys.sort(function (a, b) {
      return String(all[a].updated).localeCompare(String(all[b].updated))
    })

    while (keys.length > MAX_HISTORY) delete all[keys.shift()]
  }

  rawSet('history', all)
}

function historyRemove(provider, itemId) {
  var all = historyAll()

  delete all[historyKey(provider, itemId)]

  rawSet('history', all)
}

function historyClear() {
  rawSet('history', {})
}

function historyList() {
  var all = historyAll()
  var list = []

  for (var key in all) {
    if (Object.prototype.hasOwnProperty.call(all, key)) list.push(all[key])
  }

  list.sort(function (a, b) {
    return String(b.updated).localeCompare(String(a.updated))
  })

  return list
}

function historyCount() {
  return historyList().length
}

/* ------------------------------------------------------------------ */
/* Per-stream statistics (used by ranking)                            */
/* ------------------------------------------------------------------ */

function statsAll() {
  var value = rawGet('stats', {})

  return util.isObject(value) ? value : {}
}

function statsKey(stream) {
  if (!stream) return ''

  return String(stream.provider || '') + '|' + String(stream.id || stream.url || '').slice(0, 180)
}

function statsGet(stream) {
  var entry = statsAll()[statsKey(stream)]

  return util.isObject(entry) ? entry : null
}

function statsSuccess(stream, ms) {
  var key = statsKey(stream)

  if (!key) return

  var all = statsAll()
  var entry = all[key] || { ok: 0, fail: 0, avg: 0, last: 0, at: '' }

  entry.ok = (entry.ok || 0) + 1
  entry.last = Math.max(0, Math.round(Number(ms) || 0))
  entry.avg = entry.avg ? Math.round((entry.avg * (entry.ok - 1) + entry.last) / entry.ok) : entry.last
  entry.at = new Date().toISOString()

  all[key] = entry

  rawSet('stats', all)
}

function statsFailure(stream, ms) {
  var key = statsKey(stream)

  if (!key) return

  var all = statsAll()
  var entry = all[key] || { ok: 0, fail: 0, avg: 0, last: 0, at: '' }

  entry.fail = (entry.fail || 0) + 1
  entry.last = Math.max(0, Math.round(Number(ms) || 0))
  entry.at = new Date().toISOString()

  all[key] = entry

  rawSet('stats', all)
}

function statsClear() {
  rawSet('stats', {})
}

/* ------------------------------------------------------------------ */
/* Catalog meta                                                       */
/* ------------------------------------------------------------------ */

function catalogMeta() {
  var value = rawGet('catalog_meta', null)

  return util.isObject(value) ? value : null
}

function setCatalogMeta(meta) {
  rawSet('catalog_meta', util.assign({ at: new Date().toISOString() }, meta || {}))
}

module.exports = {
  PREFIX: PREFIX,
  SETTINGS: SETTINGS,
  rawGet: rawGet,
  rawSet: rawSet,
  rawRemove: rawRemove,
  field: field,
  setField: setField,
  flag: flag,
  choice: choice,
  isEnabled: isEnabled,
  cardButtonEnabled: cardButtonEnabled,
  menuItemEnabled: menuItemEnabled,
  preferredQuality: preferredQuality,
  preferredVoice: preferredVoice,
  preferredProvider: preferredProvider,
  directUrl: directUrl,
  vkUrl: vkUrl,
  lampacUrl: lampacUrl,
  autoSelectEnabled: autoSelectEnabled,
  lastSuccessEnabled: lastSuccessEnabled,
  saveProgressEnabled: saveProgressEnabled,
  autoContinueEnabled: autoContinueEnabled,
  dataSaverEnabled: dataSaverEnabled,
  diagnosticsEnabled: diagnosticsEnabled,
  showTestSources: showTestSources,
  timeoutMs: timeoutMs,
  concurrency: concurrency,
  lowPower: lowPower,
  resetAll: resetAll,
  diag: diag,
  diagPush: diagPush,
  lastError: lastError,
  timing: timing,
  setTiming: setTiming,
  clearDiagnostics: clearDiagnostics,
  setAttempts: setAttempts,
  attempts: attempts,
  historyAll: historyAll,
  historyKey: historyKey,
  historyGet: historyGet,
  historySet: historySet,
  historyRemove: historyRemove,
  historyClear: historyClear,
  historyList: historyList,
  historyCount: historyCount,
  statsGet: statsGet,
  statsAll: statsAll,
  statsSuccess: statsSuccess,
  statsFailure: statsFailure,
  statsClear: statsClear,
  catalogMeta: catalogMeta,
  setCatalogMeta: setCatalogMeta
}

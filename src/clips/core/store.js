/**
 * TVSMART Clips - хранилище.
 *
 * Все ключи под префиксом tvsmart_clips_. Никогда не трогаем ключи Lampa и
 * других плагинов. История и диагностика — только наши.
 */
'use strict'

var util = require('./util')

var PREFIX = 'tvsmart_clips_'
var MAX_DIAG = 40

var memory = {}

var SETTINGS = {
  enabled: 'tvsmart_clips_enabled',
  pageSize: 'tvsmart_clips_page_size',
  diagnostics: 'tvsmart_clips_diagnostics',
  lastItem: 'tvsmart_clips_last_item'
}

function hasLampa() {
  return typeof window !== 'undefined' && window.Lampa && window.Lampa.Storage &&
    util.isFunction(window.Lampa.Storage.get) && util.isFunction(window.Lampa.Storage.set)
}

function rawGet(key, fallback) {
  var value

  try {
    if (hasLampa()) value = window.Lampa.Storage.get(PREFIX + key, fallback)
    else if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem(PREFIX + key)
      value = raw === null ? fallback : JSON.parse(raw)
    }
    else value = memory[PREFIX + key]
  }
  catch (e) { value = undefined }

  if (typeof value === 'undefined' || value === null) return fallback

  return value
}

function rawSet(key, value) {
  try {
    if (hasLampa()) window.Lampa.Storage.set(PREFIX + key, value)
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
    if (hasLampa()) window.Lampa.Storage.set(PREFIX + key, '')
    else if (typeof localStorage !== 'undefined') localStorage.removeItem(PREFIX + key)
    else delete memory[PREFIX + key]
  }
  catch (e) { /* ignore */ }
}

function field(name) {
  try {
    if (typeof window !== 'undefined' && window.Lampa && window.Lampa.Storage && window.Lampa.Storage.field) {
      return window.Lampa.Storage.field(name)
    }
  }
  catch (e) { /* ignore */ }

  return rawGet(String(name).replace(PREFIX, ''), '')
}

function flag(name, fallback) {
  var value = field(name)

  if (value === null || typeof value === 'undefined' || value === '') return fallback

  return value === true || value === 'true' || value === 1 || value === '1'
}

function isEnabled() {
  return flag(SETTINGS.enabled, true)
}

function diagnosticsEnabled() {
  return flag(SETTINGS.diagnostics, true)
}

/** Размер страницы каталога: 12 по умолчанию, 6..24. */
function pageSize() {
  var value = parseInt(String(field(SETTINGS.pageSize) || ''), 10)

  if (!value || isNaN(value)) value = 12

  return Math.max(6, Math.min(24, value))
}

function lastItemId() {
  return String(field(SETTINGS.lastItem) || '')
}

function setLastItemId(id) {
  rawSet('last_item', String(id || ''))
}

function diag() {
  var list = rawGet('diag', [])

  return util.isArray(list) ? list : []
}

function diagPush(type, message) {
  if (!diagnosticsEnabled()) return

  var list = diag()

  list.push({
    t: new Date().toISOString(),
    y: String(type),
    m: String(message).slice(0, 500)
  })

  while (list.length > MAX_DIAG) list.shift()

  rawSet('diag', list)
}

function clearDiagnostics() {
  rawRemove('diag')
  rawRemove('last_error')
  rawSet('diag', [])
}

function lastError() {
  var value = rawGet('last_error', null)

  return util.isObject(value) ? value : null
}

function setLastError(message) {
  rawSet('last_error', { t: new Date().toISOString(), m: String(message).slice(0, 500) })
}

function stats() {
  var value = rawGet('stats', null)

  return util.isObject(value) ? value : { plays: 0, firstFrames: 0, fiveSeconds: 0, failures: 0 }
}

function statBump(name) {
  var value = stats()

  value[name] = (Number(value[name]) || 0) + 1

  rawSet('stats', value)
}

function lastProof() {
  var value = rawGet('proof', null)

  return util.isObject(value) ? value : null
}

function setProof(data) {
  rawSet('proof', util.assign({ at: new Date().toISOString() }, data || {}))
}

function reset() {
  rawRemove('diag')
  rawRemove('last_error')
  rawRemove('stats')
  rawRemove('proof')
  rawRemove('last_item')
}

module.exports = {
  PREFIX: PREFIX,
  SETTINGS: SETTINGS,
  rawGet: rawGet,
  rawSet: rawSet,
  rawRemove: rawRemove,
  field: field,
  flag: flag,
  isEnabled: isEnabled,
  diagnosticsEnabled: diagnosticsEnabled,
  pageSize: pageSize,
  lastItemId: lastItemId,
  setLastItemId: setLastItemId,
  diag: diag,
  diagPush: diagPush,
  clearDiagnostics: clearDiagnostics,
  lastError: lastError,
  setLastError: setLastError,
  stats: stats,
  statBump: statBump,
  lastProof: lastProof,
  setProof: setProof,
  reset: reset
}

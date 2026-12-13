/**
 * TVSMART Online - manual clarification (Этап 8).
 *
 * When a card cannot be matched confidently, the user picks the right entry by
 * hand. That choice must:
 *
 *   - be remembered per card (source + id + year + type + provider), never per
 *     bare title - "Дюна" is 1984, 2021 and two different films;
 *   - survive a plugin restart;
 *   - be forgotten when the remembered record disappears from the provider, so
 *     the user is asked again instead of being sent to a dead stream;
 *   - be resettable in one action.
 */
'use strict'

var util = require('./util')
var store = require('./store')

var SETTINGS = {
  prefix: 'tvsmart_online_clarify_'
}

var MEMORY_KEY = 'clarifications'

/**
 * Card coordinates that identify a clarification. A provider is part of the
 * key: the same film may be clarified differently for different providers.
 *
 * @param {object} card Lampa card
 * @param {string} providerId provider the choice belongs to
 * @returns {string}
 */
function keyOf(card, providerId) {
  card = card || {}

  var source = card.source || (card.info && card.info.source) || 'tmdb'
  var id = card.id || card.card_id || card.tmdb_id || card.kinopoisk_id || ''
  var year = String(card.year || card.release_date || card.first_air_date || '').slice(0, 4)
  var type = card.type || (card.name && card.original_name ? 'tv' : 'movie')

  return [
    util.normalizeTitle(source),
    String(id || ''),
    year || '0',
    type || 'movie',
    providerId || 'any'
  ].join('|')
}

function all() {
  var value = store.rawGet(MEMORY_KEY, {})

  return util.isObject(value) ? value : {}
}

function save(entries) {
  store.rawSet(MEMORY_KEY, entries || {})
}

/**
 * Remember a manual choice.
 *
 * @param {object} card
 * @param {object} item the provider item the user picked
 * @returns {object} the stored entry
 */
function remember(card, item) {
  item = item || {}

  var key = keyOf(card, item.provider)

  var entry = {
    key: key,
    provider: item.provider || '',
    providerName: item.providerName || item.provider || '',
    itemId: item.id || item.itemId || '',
    externalVideoId: item.externalVideoId || item.external_video_id || '',
    title: item.title || '',
    originalTitle: item.original_title || item.original_name || '',
    year: Number(item.year || item.release_year) || 0,
    type: item.type || 'movie',
    editionId: item.editionId || 'original',
    savedAt: new Date().toISOString()
  }

  var entries = all()

  entries[key] = entry

  save(entries)
  store.diagPush('clarify', 'запомнено: ' + entry.title + ' (' + (entry.year || 'год неизвестен') + ') для ' + entry.provider)

  return entry
}

/**
 * Read the remembered choice for a card.
 *
 * @param {object} card
 * @param {string} providerId
 * @returns {object|null}
 */
function get(card, providerId) {
  var entries = all()

  return util.isObject(entries[keyOf(card, providerId)]) ? entries[keyOf(card, providerId)] : null
}

/**
 * Forget one clarification (card + provider).
 */
function forget(card, providerId) {
  var entries = all()
  var key = keyOf(card, providerId)

  if (!entries[key]) return false

  delete entries[key]

  save(entries)
  store.diagPush('clarify', 'уточнение сброшено: ' + key)

  return true
}

function clear() {
  save({})
  store.diagPush('clarify', 'все уточнения сброшены')
}

/**
 * Is the remembered record still offered by the provider?
 *
 * A clarification that points at a removed video must not silently play a
 * different film or a dead embed. The caller passes the freshly loaded catalog
 * of that provider; the entry is dropped when the id is gone.
 *
 * @param {object} entry remembered clarification
 * @param {Array} items current provider items (objects with id/externalVideoId)
 * @returns {{valid:boolean, reason:string}}
 */
function check(entry, items) {
  if (!entry) return { valid: false, reason: 'Уточнение не задано' }

  if (!util.isArray(items) || !items.length) {
    return { valid: false, reason: 'Каталог провайдера пуст или недоступен' }
  }

  var wantedId = String(entry.itemId || '')
  var wantedVideo = String(entry.externalVideoId || '')

  for (var i = 0; i < items.length; i++) {
    var item = items[i] || {}

    if (wantedId && String(item.id || '') === wantedId) return { valid: true, reason: '' }

    if (wantedVideo && String(item.externalVideoId || item.external_video_id || '') === wantedVideo) {
      return { valid: true, reason: '' }
    }
  }

  return { valid: false, reason: 'Ранее выбранная запись больше не доступна у провайдера' }
}

/**
 * Drop every clarification that is no longer present in the catalog.
 * Called after a catalog refresh so a stale choice is not retried forever.
 *
 * @param {object} catalogByProvider {providerId: [items]}
 * @returns {Array} removed keys
 */
function prune(catalogByProvider) {
  catalogByProvider = catalogByProvider || {}

  var entries = all()
  var removed = []

  for (var key in entries) {
    if (!Object.prototype.hasOwnProperty.call(entries, key)) continue

    var entry = entries[key]
    var items = catalogByProvider[entry.provider]

    if (!util.isArray(items)) continue

    if (!check(entry, items).valid) {
      delete entries[key]
      removed.push(key)
    }
  }

  if (removed.length) save(entries)

  return removed
}

module.exports = {
  SETTINGS: SETTINGS,
  keyOf: keyOf,
  remember: remember,
  get: get,
  forget: forget,
  clear: clear,
  check: check,
  prune: prune,
  all: all
}

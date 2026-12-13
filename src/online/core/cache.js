/**
 * TVSMART Online - caches.
 *
 * The old code had two independent caches (providers/index.js and ui.js
 * `resolved`), which meant a "refresh" button could still return the old list
 * and a temporary stream URL could be reused after it expired.
 *
 * There are now three named caches with different lifetimes and different
 * invalidation rules:
 *
 *   metadata  - catalog item data (title, year, license). Long TTL, safe.
 *   search    - provider search results for a card. Medium TTL, dropped by
 *               "обновить поиск" (force = true).
 *   streams   - resolved playable URLs. Short TTL, honours per-entry
 *               `expiresAt` so a signed URL is never replayed after expiry.
 *
 * All values are copied on read so callers cannot mutate a cached object and
 * silently break the next reader.
 */
'use strict'

var util = require('./util')

var LIMITS = {
  metadata: 160,
  sources: 120,
  search: 60,
  streams: 80,
  health: 60
}

var DEFAULTS = {
  metadata: 7 * 24 * 60 * 60 * 1000,   // catalog metadata
  sources: 6 * 60 * 60 * 1000,         // provider source list
  search: 30 * 60 * 1000,              // a card search with results
  streams: 10 * 60 * 1000,             // resolved playable URL
  health: 2 * 60 * 1000                // provider health probe
}

var stores = {
  metadata: {},
  sources: {},
  search: {},
  streams: {},
  health: {}
}

var generations = {
  metadata: 0,
  sources: 0,
  search: 0,
  streams: 0,
  health: 0
}

var counters = {
  metadata: 0,
  sources: 0,
  search: 0,
  streams: 0,
  health: 0
}

// Cache schema version. Bumping it discards entries written by an older shape,
// so a plugin update never reads a stale object with a different structure.
var SCHEMA = 2

function kindOf(kind) {
  return stores[kind] ? kind : 'search'
}

function now() {
  return Date.now()
}

function keysOf(bucket) {
  var keys = []

  for (var key in bucket) {
    if (Object.prototype.hasOwnProperty.call(bucket, key)) keys.push(key)
  }

  return keys
}

function trim(kind) {
  var bucket = stores[kind]
  var keys = keysOf(bucket)
  var limit = LIMITS[kind] || 40

  if (keys.length <= limit) return

  // Drop the oldest entries first.
  keys.sort(function (a, b) {
    return (bucket[a].at || 0) - (bucket[b].at || 0)
  })

  while (keys.length > limit) delete bucket[keys.shift()]
}

function get(kind, key) {
  kind = kindOf(kind)

  var bucket = stores[kind]
  var entry = bucket[key]

  if (!entry) return null

  var nowMs = now()

  if (entry.generation !== generations[kind]) {
    delete bucket[key]
    return null
  }

  if (entry.schema !== SCHEMA) {
    delete bucket[key]
    return null
  }

  if (entry.expires < nowMs) {
    delete bucket[key]
    return null
  }

  // Temporary stream URLs carry their own expiry (expiresAt, epoch ms).
  if (entry.expiresAt && entry.expiresAt <= nowMs) {
    delete bucket[key]
    return null
  }

  return {
    value: util.clone(entry.value),
    at: entry.at,
    ttl: entry.expires - entry.at,
    expires: entry.expires,
    expiresAt: entry.expiresAt || 0,
    hit: true
  }
}

/**
 * Put a value into a cache.
 * @param {string} kind metadata|search|streams
 * @param {string} key
 * @param {*} value
 * @param {object} options {ttl, expiresAt}
 */
function set(kind, key, value, options) {
  kind = kindOf(kind)
  options = options || {}

  if (!key) return null

  var nowMs = now()
  var ttl = Number(options.ttl)
  var expiresAt = Number(options.expiresAt) || 0

  if (!ttl || ttl <= 0) ttl = DEFAULTS[kind]
  if (expiresAt && expiresAt - nowMs < ttl) ttl = Math.max(500, expiresAt - nowMs)

  stores[kind][key] = {
    value: util.clone(value),
    at: nowMs,
    expires: nowMs + Math.max(500, Math.min(ttl, 7 * 24 * 60 * 60 * 1000)),
    expiresAt: expiresAt,
    generation: generations[kind],
    schema: SCHEMA
  }

  counters[kind]++
  trim(kind)

  return true
}

/**
 * Invalidate one cache: bump the generation so every previously returned
 * entry is ignored even before it expires. This is what makes "обновить поиск"
 * genuinely bypass the old result instead of returning it from a second cache.
 */
function invalidate(kind) {
  if (kind) {
    kind = kindOf(kind)
    generations[kind]++
    stores[kind] = {}
    return true
  }

  for (var name in stores) {
    if (Object.prototype.hasOwnProperty.call(stores, name)) invalidate(name)
  }

  return true
}

function clear() {
  for (var name in stores) {
    if (!Object.prototype.hasOwnProperty.call(stores, name)) continue

    stores[name] = {}
    generations[name]++
  }

  return true
}

function stats() {
  var counts = {}
  var total = 0

  for (var name in stores) {
    if (!Object.prototype.hasOwnProperty.call(stores, name)) continue

    counts[name] = keysOf(stores[name]).length
    total += counts[name]
  }

  counts.total = total
  counts.generations = util.clone(generations)
  counts.writes = util.clone(counters)

  return counts
}

module.exports = {
  SCHEMA: SCHEMA,
  LIMITS: LIMITS,
  DEFAULTS: DEFAULTS,
  get: get,
  set: set,
  invalidate: invalidate,
  clear: clear,
  stats: stats
}

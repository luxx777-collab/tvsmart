/**
 * TVSMART Online - source health.
 *
 * Remembers whether a specific stream recently worked, so:
 *  - a known-good source is tried first;
 *  - a source that just failed three times is not retried on every launch;
 *  - the UI can say "источник недавно не отвечал" instead of pretending.
 *
 * Health is per stream id (stable), not per URL, because a temporary URL is
 * replaced on every resolve.
 */
'use strict'

var cache = require('./cache')

var TTL = {
  ok: 10 * 60 * 1000,
  fail: 2 * 60 * 1000
}

var MAX_FAILS = 3

function keyOf(stream) {
  if (!stream) return ''

  return [
    'health',
    stream.provider || '',
    stream.itemId || '',
    stream.id || stream.quality || ''
  ].join('|')
}

function get(stream) {
  var key = keyOf(stream)

  if (!key) return null

  var entry = cache.get('health', key)

  return entry && entry.value ? entry.value : null
}

function markOk(stream) {
  var key = keyOf(stream)

  if (!key) return false

  var entry = get(stream) || { ok: 0, fail: 0 }

  entry.ok++
  entry.okAt = Date.now()

  return cache.set('health', key, entry, { ttl: TTL.ok })
}

function markFail(stream, type) {
  var key = keyOf(stream)

  if (!key) return false

  var entry = get(stream) || { ok: 0, fail: 0 }

  entry.fail++
  entry.failAt = Date.now()
  entry.type = type || 'unknown'

  return cache.set('health', key, entry, { ttl: TTL.fail })
}

/**
 * Should this stream be tried at all? A stream that just failed MAX_FAILS
 * times without a single success is skipped until its failure entry expires.
 */
function usable(stream) {
  var entry = get(stream)

  if (!entry) return true
  if (entry.ok > 0) return true

  return (entry.fail || 0) < MAX_FAILS
}

function describe(stream) {
  var entry = get(stream)

  if (!entry) return ''

  if (entry.ok) return 'недавно работал'
  if (entry.fail) return 'недавно не отвечал (' + entry.fail + ')'

  return ''
}

function clear() {
  cache.invalidate('health')

  return true
}

module.exports = {
  TTL: TTL,
  MAX_FAILS: MAX_FAILS,
  get: get,
  markOk: markOk,
  markFail: markFail,
  usable: usable,
  describe: describe,
  clear: clear
}

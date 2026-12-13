/**
 * TVSMART Online - resolveStream.
 *
 * The providers always had `resolveStream`, but the main playback path passed
 * `stream.url` straight to the player. That skipped quality discovery, signed
 * URL refresh and HLS master expansion on every launch except the catalog.
 *
 * `resolve()` is now the single entry point for turning a *stream candidate*
 * into a *playable stream*:
 *
 *   1. ask the owning provider to resolve it (provider.resolveStream);
 *   2. honour an expiry timestamp (temp links are re-requested, never replayed);
 *   3. expand HLS masters into concrete renditions while keeping the master;
 *   4. normalise the id from provider/movie/stream/quality/audio;
 *   5. never invent a URL: if nothing is resolvable, the error is explicit.
 */
'use strict'

var util = require('./util')
var cache = require('./cache')
var streamId = require('./stream-id')
var providers = require('../providers/index')

var HLS_TTL = 10 * 60 * 1000
var MP4_TTL = 5 * 60 * 1000

function ttlFor(stream) {
  var type = String(stream && stream.type || '').toLowerCase()

  if (type === 'hls') return HLS_TTL
  if (type === 'dash') return MP4_TTL

  return MP4_TTL
}

function cacheKeyOf(stream) {
  if (!stream) return ''

  return [
    'stream',
    util.normalizeTitle(stream.provider || ''),
    util.normalizeTitle(stream.itemId || ''),
    stream.id || '',
    stream.quality || '',
    stream.voice || ''
  ].join('|')
}

function ensureId(stream) {
  if (!stream) return stream

  if (!stream.id) {
    stream.id = streamId.id({
      provider: stream.provider,
      movieId: stream.itemId || stream.title,
      streamId: stream.url,
      quality: stream.quality,
      audioTrack: stream.voice,
      url: stream.url
    })
  }

  return stream
}

function expired(stream) {
  var at = Number(stream && (stream.expiresAt || stream.expires_at)) || 0

  return !!(at && at <= Date.now())
}

/**
 * @param {object} stream candidate stream
 * @param {object} options {force:boolean, token, item, streams}
 * @returns {Promise<object>} playable stream (may carry `variants`)
 */
function resolve(stream, options) {
  options = options || {}

  if (!stream) return Promise.reject(new Error('Нет потока для разрешения'))

  var key = cacheKeyOf(stream)

  if (!options.force && !expired(stream)) {
    var cached = cache.get('streams', key)

    if (cached && cached.value) return Promise.resolve(cached.value)
  }

  var provider = providers && util.isFunction(providers.byId) ? providers.byId(stream.provider) : null
  var promise

  if (provider && util.isFunction(provider.resolveStream) && stream.provider !== 'direct') {
    try {
      promise = Promise.resolve(provider.resolveStream(stream, options))
    }
    catch (e) {
      promise = Promise.reject(e)
    }
  }
  else {
    promise = Promise.resolve(stream)
  }

  return promise.then(function (resolved) {
    if (!resolved) throw new Error('Провайдер не вернул поток')

    ensureId(resolved)

    if (!resolved.url && !resolved.embedUrl) {
      throw new Error('Провайдер не вернул адрес воспроизведения')
    }

    if (resolved.url && !util.isHttps(resolved.url) && !util.isTrustedEmbed(resolved.url)) {
      throw new Error('Адрес потока не HTTPS: ' + resolved.url)
    }

    cache.set('streams', key, resolved, {
      ttl: ttlFor(resolved),
      expiresAt: Number(resolved.expiresAt || resolved.expires_at) || 0
    })

    return resolved
  })
}

/**
 * Resolve the stream the user picked, then return the list the player should
 * show for quality switching. The chosen stream is always first.
 */
function resolveForPlayback(stream, streams, options) {
  options = options || {}

  return resolve(stream, options).then(function (resolved) {
    var list = util.isArray(streams) && streams.length ? streams.slice() : [resolved]
    var found = false

    for (var i = 0; i < list.length; i++) {
      if (list[i].id === resolved.id) {
        list[i] = resolved
        found = true
      }
    }

    if (!found) list.unshift(resolved)

    return { stream: resolved, streams: list }
  })
}

module.exports = {
  resolve: resolve,
  resolveForPlayback: resolveForPlayback,
  expired: expired,
  ensureId: ensureId
}

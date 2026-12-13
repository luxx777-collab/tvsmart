/**
 * TVSMART Online - stream identity.
 *
 * Stream IDs must describe the stream, not the CDN that happened to host a
 * demo file. The previous code hardcoded "open-bbb-hls-720p" for every Mux
 * rendition, which made it impossible to tell two different films apart.
 *
 * The ID is derived from the real coordinates of the stream:
 *
 *   providerId:moviId:streamId:quality:audioTrack
 *
 * HLS renditions keep the master playlist as their parent so the player can
 * still use adaptive playback.
 */
'use strict'

var util = require('./util')

function clean(value) {
  return String(value === null || typeof value === 'undefined' ? '' : value)
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

function slug(value) {
  return clean(value)
    .toLowerCase()
    .replace(/[\u0451]/g, 'е')
    .replace(/[^a-z0-9а-я]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function hash(value) {
  var text = String(value || '')
  var result = 5381

  for (var i = 0; i < text.length; i++) result = ((result << 5) + result + text.charCodeAt(i)) >>> 0

  return result.toString(36)
}

/**
 * Build a stable stream id.
 * @param {object} parts {provider, movieId, streamId, quality, audioTrack, height}
 */
function id(parts) {
  parts = parts || {}

  var provider = slug(parts.provider || 'unknown')
  var movie = slug(parts.movieId || 'item')
  var stream = slug(parts.streamId || '')

  var quality = slug(parts.quality || '')
  var audio = slug(parts.audioTrack || parts.voice || '')

  var tail = stream || (quality ? 'q-' + quality : 'auto')

  if (quality && stream.indexOf(quality) === -1) tail += '-' + quality
  if (audio) tail += '-' + audio

  // A short deterministic suffix keeps the ID unique even when the readable
  // part is cut by the slug length limit.
  var digest = hash([provider, parts.movieId || '', parts.streamId || '', quality, audio, parts.url || ''].join('|'))

  return [provider, movie, tail, digest].join(':')
}

/**
 * Derive the id of an HLS rendition from the master playlist stream.
 * The rendition id is stable per movie/quality/audio and does not mention Mux.
 */
function hlsId(parts) {
  parts = parts || {}

  return id({
    provider: parts.provider,
    movieId: parts.movieId,
    streamId: 'hls-' + (parts.height ? parts.height + 'p' : (parts.quality || 'auto')),
    quality: parts.quality,
    audioTrack: parts.audioTrack,
    url: parts.url
  })
}

function first() {
  for (var i = 0; i < arguments.length; i++) {
    var value = clean(arguments[i])

    if (value) return value
  }

  return ''
}

/**
 * Stable coordinates of a stream inside its provider.
 *
 * A provider may return two different videos that have the same voice, no
 * temporary URL and no lasting page URL (VK embeds, RUTUBE records). Grouping
 * those by "no URL" silently deletes one of them, so identity always includes
 * the provider's own video/track coordinates when they exist.
 *
 * @param {object} stream
 * @returns {string}
 */
function identity(stream) {
  stream = stream || {}

  return [
    first(stream.itemId, stream.item_id, stream.movieId),
    first(stream.externalVideoId, stream.external_video_id, stream.externalId, stream.external_id),
    first(stream.editionId, stream.edition_id, 'original'),
    first(stream.season),
    first(stream.episode),
    first(stream.streamId, stream.stream_id, stream.id),
    first(stream.quality),
    first(stream.voiceId, stream.voice_id, stream.audioTrack, stream.voice)
  ].join('/')
}

/**
 * Group key used for deduplication.
 *
 * Two rules, in order:
 *   1. The same playable address from the same provider with the same voice is
 *      one stream, however the provider formatted its own ID.
 *   2. Without an address, identity comes from provider video coordinates.
 *      Two VK videos (-1_2 and -1_3) or two RUTUBE records stay distinct even
 *      when both have no URL and the same voice.
 */
function dedupeKey(stream) {
  if (!stream) return ''

  var provider = first(stream.provider, stream.providerId, stream.provider_id)
  var voice = voiceKey(stream)
  var url = first(stream.url)
  var embed = first(stream.embedUrl, stream.embed_url)

  if (url) return ['url', provider, url, voice].join('|')
  if (embed) return ['embed', provider, embed, voice].join('|')

  return ['id', provider, identity(stream)].join('|')
}

/**
 * Voice identity used in grouping.
 *
 * An absent voice and the label "Оригинал" are the same track: the catalog
 * leaves the field empty for a single original audio track, while exported
 * streams spell it out. Treating them as different tracks produced two entries
 * for the same URL - and two rows in the quality map.
 *
 * @param {object} stream
 * @returns {string}
 */
function voiceKey(stream) {
  var value = first(stream.voiceId, stream.voice_id, stream.audioTrack, stream.voice)

  if (!value) return 'original'

  var text = clean(value).toLowerCase()

  if (/^(оригинал|original|оригинальная дорожка|original audio)$/.test(text)) return 'original'

  return text
}

module.exports = {
  id: id,
  hlsId: hlsId,
  slug: slug,
  hash: hash,
  dedupeKey: dedupeKey,
  voiceKey: voiceKey,
  identity: identity
}

/**
 * TVSMART Online - provider primitives.
 *
 * A provider is a plain object implementing:
 *   init() -> Promise
 *   search(query, options) -> Promise<[item]>
 *   getSeasons(item) -> Promise<[season]>
 *   getEpisodes(item, season) -> Promise<[episode]>
 *   getVoices(item) -> Promise<[voice]>
 *   getStreams(item, options) -> Promise<[stream]>
 *   resolveStream(stream, options) -> Promise<stream>
 *   healthCheck() -> Promise<{ok, status, detail, ms}>
 *   destroy()
 *
 * Only real data is allowed here: no generated titles, no invented URLs.
 */
'use strict'

var util = require('../core/util')
var streamId = require('../core/stream-id')

function timeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    var finished = false

    var timer = setTimeout(function () {
      if (finished) return

      finished = true

      var error = new Error('Таймаут: ' + (label || 'операция') + ' (' + Math.round(ms / 1000) + ' с)')

      error.code = 'timeout'
      reject(error)
    }, ms)

    promise.then(function (value) {
      if (finished) return

      finished = true
      clearTimeout(timer)
      resolve(value)
    }, function (error) {
      if (finished) return

      finished = true
      clearTimeout(timer)
      reject(error)
    })
  })
}

function normalizeItem(provider, data) {
  var item = util.assign({}, data)

  item.provider = provider.id
  item.providerName = provider.name
  item.streams = util.isArray(data.streams) ? data.streams : []
  item.genres = util.isArray(data.genres) ? data.genres : []
  item.type = data.type || 'movie'
  item.poster = data.poster || ''

  return item
}

function normalizeStream(provider, item, data) {
  var stream = util.assign({}, data)

  stream.provider = provider.id
  stream.providerName = provider.name
  stream.itemId = item.id
  stream.title = item.title
  stream.poster = item.poster || ''
  stream.type = data.type || util.guessType(data.url)
  stream.quality = data.quality || 'auto'
  stream.qualityRank = util.qualityRank(stream.quality)
  stream.voice = data.voice || 'Оригинал'
  stream.voiceLang = data.voiceLang || data.voice_lang || ''
  stream.original = typeof data.original === 'boolean' ? data.original : (stream.voiceLang === 'en' || /оригинал|original/i.test(stream.voice))
  stream.ads = data.ads === true
  stream.subtitles = util.isArray(data.subtitles) ? data.subtitles : []
  stream.headers = util.isObject(data.headers) ? data.headers : {}
  stream.embedUrl = data.embedUrl || data.embed_url || ''
  stream.pageUrl = data.pageUrl || data.page_url || item.sourceUrl || ''
  stream.playbackMode = data.playbackMode || data.playback_mode || ''
  stream.expiresAt = Number(data.expiresAt || data.expires_at) || 0

  // Stable provider coordinates. These survive when the temporary playable URL
  // is gone, and they are what keeps two different videos of the same provider
  // apart in dedupe and in history (a missing URL is not an identity).
  stream.externalVideoId = data.externalVideoId || data.external_video_id || data.externalId || data.external_id ||
    item.externalVideoId || item.external_video_id || item.external_id || ''
  stream.voiceId = data.voiceId || data.voice_id || ''
  stream.editionId = data.editionId || data.edition_id || item.editionId || item.edition_id || 'original'
  stream.season = Number(data.season || item.season) || 0
  stream.episode = Number(data.episode || item.episode) || 0

  if (!stream.id) {
    stream.id = streamId.id({
      provider: provider.id,
      movieId: item.id,
      streamId: stream.externalVideoId || stream.url || stream.embedUrl || stream.type,
      quality: stream.quality,
      audioTrack: stream.voiceId || stream.voice,
      url: stream.url || stream.embedUrl
    })
  }

  return stream
}

function voicesOf(streams) {
  var seen = {}
  var list = []

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]
    var name = stream.voice || 'Оригинал'

    if (seen[name]) continue

    seen[name] = true

    list.push({
      name: name,
      language: stream.voiceLang || '',
      original: stream.original === true
    })
  }

  return list
}

function dedupe(streams) {
  var seen = {}
  var list = []

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]
    var key = streamId.dedupeKey(stream)

    if (seen[key] !== undefined) {
      // Same stream: prefer the entry that actually carries a playable address
      // (a resolved one) over a bare candidate that was returned first.
      var index = seen[key]
      var kept = list[index]

      if ((!kept.url && !kept.embedUrl) && (stream.url || stream.embedUrl)) list[index] = stream

      continue
    }

    seen[key] = list.length
    list.push(stream)
  }

  return list
}

function failProvider(provider, message) {
  var error = new Error('[' + provider.name + '] ' + message)

  error.code = 'unverified'

  return error
}

module.exports = {
  timeout: timeout,
  normalizeItem: normalizeItem,
  normalizeStream: normalizeStream,
  voicesOf: voicesOf,
  dedupe: dedupe,
  failProvider: failProvider
}

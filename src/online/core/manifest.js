/**
 * TVSMART Online - HLS manifest helpers.
 *
 * Only what is needed for honest source discovery: read a master playlist,
 * list its renditions and detect encryption. Playback itself is always done
 * by Lampa's player (hls.js / native HLS), never by this plugin.
 */
'use strict'

var util = require('./util')

function isMaster(text) {
  return String(text || '').indexOf('#EXT-X-STREAM-INF') > -1
}

function baseOf(url) {
  var clean = String(url || '').split('#')[0].split('?')[0]
  var index = clean.lastIndexOf('/')

  return index > -1 ? clean.slice(0, index + 1) : clean
}

function resolveUrl(base, link) {
  link = String(link || '').replace(/^\s+|\s+$/g, '')

  if (!link) return ''
  if (/^https?:\/\//i.test(link)) return link

  if (link.charAt(0) === '/') {
    var match = String(base).match(/^(https?:\/\/[^\/]+)/i)

    return match ? match[1] + link : link
  }

  return baseOf(base) + link
}

function attr(line, name) {
  var match = String(line).match(new RegExp(name + '=(?:"([^"]*)"|([^,]*))', 'i'))

  if (!match) return ''

  return String(match[1] || match[2] || '').replace(/^\s+|\s+$/g, '')
}

/**
 * Parse a master playlist.
 * @param {string} text
 * @param {string} url absolute URL of the manifest
 * @returns {Array} [{label, height, bandwidth, url}]
 */
function parseMaster(text, url) {
  var lines = String(text || '').split(/\r?\n/)
  var list = []
  var pending = null

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/^\s+|\s+$/g, '')

    if (line.indexOf('#EXT-X-STREAM-INF') === 0) {
      pending = line
      continue
    }

    if (pending && line && line.charAt(0) !== '#') {
      var resolution = attr(pending, 'RESOLUTION')
      var height = 0

      if (resolution) {
        var parts = resolution.split('x')
        height = parseInt(parts[1], 10) || 0
      }

      var bandwidth = parseInt(attr(pending, 'BANDWIDTH'), 10) || 0
      var name = attr(pending, 'NAME')

      list.push({
        label: height ? height + 'p' : (name || 'auto'),
        height: height,
        bandwidth: bandwidth,
        url: resolveUrl(url, line)
      })

      pending = null
    }
  }

  list.sort(function (a, b) {
    return (b.height || 0) - (a.height || 0)
  })

  return list
}

function parseMedia(text) {
  var lines = String(text || '').split(/\r?\n/)
  var segments = 0
  var encrypted = false
  var target = 0
  var duration = 0

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]

    if (line.indexOf('#EXT-X-TARGETDURATION:') === 0) target = parseInt(line.split(':')[1], 10) || 0
    if (line.indexOf('#EXT-X-KEY:') === 0 && line.indexOf('METHOD=NONE') === -1) encrypted = true

    if (line.indexOf('#EXTINF:') === 0) {
      segments++
      duration += parseFloat(line.split(':')[1]) || 0
    }
  }

  return {
    segments: segments,
    target: target,
    duration: Math.round(duration),
    encrypted: encrypted
  }
}

function qualityLabelOf(stream) {
  var label = util.qualityLabel(util.qualityRank(stream.quality))

  if (label === 'auto') label = stream.quality || 'auto'

  return label
}

/**
 * Label for one rendition inside its family.
 *
 * Two files can report heights that round to the same label (368 and 360 both
 * become "360p"). Using the label alone would silently drop one of them from the
 * quality map. The smallest distinct height is appended only when a sibling in
 * the same family already owns the plain label.
 *
 * @param {object} stream
 * @param {object} used map of already assigned labels in this family
 * @returns {string}
 */
function labelFor(stream, used) {
  var label = qualityLabelOf(stream)

  if (!used[label]) return label

  var height = Number(stream.height) || util.qualityRank(stream.quality)

  if (!height) return label + ' · ' + (stream.quality || 'variant')

  var distinct = label + ' · ' + height + 'p'

  return used[distinct] ? label + ' · ' + (stream.quality || height + 'p') : distinct
}

function groupKeyOf(stream) {
  return [
    stream.provider || '',
    stream.itemId || stream.item_id || '',
    stream.editionId || stream.edition_id || 'original',
    stream.season || 0,
    stream.episode || 0,
    stream.voiceId || stream.voice_id || util.normalizeTitle(stream.voice || '')
  ].join('|')
}

/**
 * Split streams into independent quality families.
 *
 * A quality switch inside Lampa must never move the user to another provider,
 * another voice, another film or another edition. Each family is therefore
 * provider + item + edition + episode + voice, and its labels point only at
 * streams from that family.
 *
 * @param {Array} streams
 * @returns {Array} [{key, provider, itemId, voice, streams: [{label, height, url, stream}]}]
 */
function qualityGroups(streams) {
  var order = []
  var buckets = {}
  var usedLabels = {}

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]

    if (!stream || !stream.url) continue

    var key = groupKeyOf(stream)

    if (!buckets[key]) {
      buckets[key] = {
        key: key,
        provider: stream.provider || '',
        itemId: stream.itemId || stream.item_id || '',
        editionId: stream.editionId || stream.edition_id || 'original',
        season: Number(stream.season) || 0,
        episode: Number(stream.episode) || 0,
        voice: stream.voice || '',
        voiceId: stream.voiceId || stream.voice_id || '',
        streams: []
      }

      usedLabels[key] = {}
      order.push(key)
    }

    var label = labelFor(stream, usedLabels[key])

    usedLabels[key][label] = true

    buckets[key].streams.push({
      label: label,
      height: util.qualityRank(stream.quality),
      url: stream.url,
      stream: stream
    })
  }

  var groups = []

  for (var g = 0; g < order.length; g++) {
    var group = buckets[order[g]]

    group.streams.sort(function (a, b) {
      return (b.height || 0) - (a.height || 0)
    })

    // Only a family with more than one distinct label can offer a switch.
    var labels = {}

    for (var s = 0; s < group.streams.length; s++) labels[group.streams[s].label] = true

    if (Object.keys(labels).length > 1) groups.push(group)
  }

  return groups
}

/**
 * Quality map for Lampa.Player.play({quality}).
 *
 * Lampa shows this list in its own player panel and switches streams there.
 * Returns null unless there is more than one quality *of the same stream*
 * (same provider, film, edition, episode and voice).
 *
 * @param {Array} streams all streams offered for the current film
 * @param {object} chosen the stream actually being played (anchors the family)
 */
function qualityMap(streams, chosen) {
  var family = chosen && chosen.url ? groupKeyOf(chosen) : ''
  var groups = qualityGroups(streams)
  var group = null

  for (var i = 0; i < groups.length; i++) {
    if (family ? groups[i].key === family : (!group && groups[i].streams.length)) group = groups[i]
  }

  if (!group) return null

  var map = {}
  var count = 0

  for (var j = 0; j < group.streams.length; j++) {
    var entry = group.streams[j]

    if (map[entry.label]) continue

    map[entry.label] = entry.url
    count++
  }

  return count > 1 ? map : null
}

module.exports = {
  isMaster: isMaster,
  parseMaster: parseMaster,
  parseMedia: parseMedia,
  resolveUrl: resolveUrl,
  qualityMap: qualityMap,
  qualityGroups: qualityGroups
}

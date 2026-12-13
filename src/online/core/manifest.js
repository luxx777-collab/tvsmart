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

/**
 * Quality map for Lampa.Player.play({quality}).
 * Lampa shows this list in its own player panel and switches streams there.
 */
function qualityMap(streams) {
  var map = {}
  var count = 0

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]

    if (!stream || !stream.url) continue

    var label = util.qualityLabel(util.qualityRank(stream.quality))

    if (label === 'auto') label = stream.quality || 'auto'

    if (map[label]) continue

    map[label] = stream.url
    count++
  }

  return count > 1 ? map : null
}

module.exports = {
  isMaster: isMaster,
  parseMaster: parseMaster,
  parseMedia: parseMedia,
  resolveUrl: resolveUrl,
  qualityMap: qualityMap
}

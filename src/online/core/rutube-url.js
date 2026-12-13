/**
 * TVSMART Online - RUTUBE video URL parser.
 *
 * Accepted public forms (see https://rutube.ru/info/embed/):
 *
 *   https://rutube.ru/video/1a7baf7b3eb80925774b0174b1e2c0f9/
 *   https://rutube.ru/video/1a7baf7b3eb80925774b0174b1e2c0f9/?p=playlist
 *   https://rutube.ru/play/embed/1a7baf7b3eb80925774b0174b1e2c0f9
 *   https://rutube.ru/play/embed/1a7baf7b3eb80925774b0174b1e2c0f9?autoStart=true
 *   1a7baf7b3eb80925774b0174b1e2c0f9
 *
 * RUTUBE video ids are 32 lowercase hex characters. They are the stable key:
 * unlike a signed CDN URL, the id does not expire.
 *
 * A page URL is never converted to an MP4. RUTUBE plays inside its own iframe
 * (src/online/playback/rutube-embed.js); a direct file is only used if RUTUBE
 * itself publishes one through a documented field, which this module does not
 * guess.
 */
'use strict'

var util = require('./util')

var PAGE_HOSTS = ['rutube.ru', 'www.rutube.ru', 'm.rutube.ru']
var EMBED_HOSTS = ['rutube.ru', 'www.rutube.ru']

var VIDEO_ID = /^[0-9a-f]{32}$/i

function hostAllowed(host, list) {
  host = String(host || '').toLowerCase()

  for (var i = 0; i < list.length; i++) {
    if (host === list[i] || host.slice(-(list[i].length + 1)) === '.' + list[i]) return true
  }

  return false
}

function isVideoId(value) {
  return VIDEO_ID.test(String(value || '').replace(/^\s+|\s+$/g, ''))
}

function normalizeId(value) {
  var text = String(value || '').replace(/^\s+|\s+$/g, '').toLowerCase()

  return isVideoId(text) ? text : ''
}

function pageUrl(id) {
  return 'https://rutube.ru/video/' + normalizeId(id) + '/'
}

/**
 * The documented embed form. Options are the ones RUTUBE documents itself;
 * nothing else is appended.
 *
 * @param {string} id
 * @param {object} options {autoStart, muted, loop, hideControls}
 */
function embedUrl(id, options) {
  options = options || {}

  var url = 'https://rutube.ru/play/embed/' + normalizeId(id)
  var query = []

  if (options.autoStart) query.push('autoStart=true')
  if (options.muted) query.push('muted=true')
  if (options.loop) query.push('loop=true')
  if (options.hideControls) query.push('hideControls=true')

  return query.length ? url + '?' + query.join('&') : url
}

/**
 * Parse any supported public RUTUBE URL (or a bare id).
 *
 * @param {string} url
 * @returns {object|null} {video_id, page_url, embed_url, canonical_key, host}
 */
function parse(url) {
  var text = String(url || '').replace(/^\s+|\s+$/g, '')

  if (!text) return null

  if (text.indexOf('://') === -1) {
    var bare = normalizeId(text)

    if (!bare) return null

    return finish(bare, 'rutube.ru', text)
  }

  var parsed

  try { parsed = new URL(text) } catch (e) { return null }

  if (!/^https?:$/.test(parsed.protocol)) return null

  var host = parsed.hostname.toLowerCase()

  if (!hostAllowed(host, PAGE_HOSTS) && !hostAllowed(host, EMBED_HOSTS)) return null

  // /play/embed/<id>
  var embed = parsed.pathname.match(/^\/play\/embed\/([0-9a-f]{32})\/?$/i)

  if (embed) return finish(embed[1], host, text)

  // /video/<id>/ or /video/<id>/
  var direct = parsed.pathname.match(/^\/video\/([0-9a-f]{32})\/?$/i)

  if (direct) return finish(direct[1], host, text)

  // /video/<id>/... (some links append a slug segment)
  var nested = parsed.pathname.match(/^\/video\/([0-9a-f]{32})(?:\/|$)/i)

  if (nested) return finish(nested[1], host, text)

  return null
}

function finish(id, host, original) {
  var videoId = normalizeId(id)

  return {
    video_id: videoId,
    host: String(host || 'rutube.ru').toLowerCase(),
    page_url: pageUrl(videoId),
    embed_url: embedUrl(videoId),
    canonical_key: 'rutube:' + videoId,
    original: original || ''
  }
}

function isSupported(url) {
  return !!parse(url)
}

function isRutubeHost(host) {
  return hostAllowed(host, PAGE_HOSTS) || hostAllowed(host, EMBED_HOSTS)
}

function originOf(url) {
  try {
    var parsed = new URL(url)
    var host = parsed.hostname.toLowerCase()

    if (!isRutubeHost(host)) return ''

    return parsed.protocol + '//' + host
  }
  catch (e) {
    return ''
  }
}

module.exports = {
  PAGE_HOSTS: PAGE_HOSTS,
  EMBED_HOSTS: EMBED_HOSTS,
  isVideoId: isVideoId,
  normalizeId: normalizeId,
  parse: parse,
  isSupported: isSupported,
  embedUrl: embedUrl,
  pageUrl: pageUrl,
  canonicalKey: function (id) { return 'rutube:' + normalizeId(id) },
  isRutubeHost: isRutubeHost,
  originOf: originOf,
  hostOf: util.hostOf
}

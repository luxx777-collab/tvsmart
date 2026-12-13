/**
 * TVSMART Online - VK video URL parser.
 *
 * Accepted public forms:
 *
 *   https://vk.com/video-20286388_456240654
 *   https://vk.com/video?z=video-20286388_456240654
 *   https://vk.com/video_ext.php?oid=-20286388&id=456240654
 *   https://vkvideo.ru/video-20286388_456240654
 *   https://vkvideo.ru/v/-20286388_456240654
 *
 * The parser keeps owner_id and video_id as separate numbers and never
 * converts a page URL into an MP4: a page, an embed and a file are three
 * different things (see playback/router.js).
 */
'use strict'

var util = require('./util')

var PAGE_HOSTS = ['vk.com', 'm.vk.com', 'vkvideo.ru', 'm.vkvideo.ru']
var EMBED_HOSTS = ['vk.com', 'vkvideo.ru', 'm.vk.com']

var VIDEO_ID = /^(-?\d+)_(\d+)$/

function hostAllowed(host, list) {
  host = String(host || '').toLowerCase()

  for (var i = 0; i < list.length; i++) {
    if (host === list[i] || host.slice(-(list[i].length + 1)) === '.' + list[i]) return true
  }

  return false
}

function parsePair(value) {
  var match = String(value || '').match(VIDEO_ID)

  if (!match) return null

  var owner = parseInt(match[1], 10)
  var video = parseInt(match[2], 10)

  if (!owner || !video) return null

  return { owner_id: owner, video_id: video }
}

/**
 * Parse an embed URL like video_ext.php?oid=-1&id=2 (optionally with hash).
 */
function parseEmbed(url) {
  var parsed

  try { parsed = new URL(url) } catch (e) { return null }

  if (!hostAllowed(parsed.hostname, EMBED_HOSTS)) return null
  if (parsed.pathname.indexOf('video_ext.php') === -1) return null

  var oid = parsed.searchParams.get('oid')
  var id = parsed.searchParams.get('id')

  if (!oid || !id) return null

  var owner = parseInt(oid, 10)
  var video = parseInt(id, 10)

  if (!owner || !video) return null

  return {
    owner_id: owner,
    video_id: video,
    hash: parsed.searchParams.get('hash') || '',
    embed_url: parsed.toString()
  }
}

/**
 * Parse any supported public VK video URL.
 *
 * @param {string} url
 * @returns {object|null} {owner_id, video_id, canonical_key, page_url, embed_url, hash, host}
 */
function parse(url) {
  var text = String(url || '').replace(/^\s+|\s+$/g, '')

  if (!text) return null

  // Bare "video-1_2" or "-1_2" input.
  if (text.indexOf('://') === -1) {
    var bare = parsePair(text.replace(/^video/, ''))

    if (!bare) return null

    return finish(bare, 'vk.com', text)
  }

  var parsed

  try { parsed = new URL(text) } catch (e) { return null }

  if (!/^https?:$/.test(parsed.protocol)) return null

  if (parsed.pathname.indexOf('video_ext.php') > -1) {
    var embed = parseEmbed(text)

    if (!embed) return null

    return {
      owner_id: embed.owner_id,
      video_id: embed.video_id,
      hash: embed.hash,
      host: parsed.hostname.toLowerCase(),
      page_url: 'https://vk.com/video' + embed.owner_id + '_' + embed.video_id,
      embed_url: embed.embed_url,
      canonical_key: 'vk:' + embed.owner_id + '_' + embed.video_id
    }
  }

  if (!hostAllowed(parsed.hostname, PAGE_HOSTS)) return null

  // /video-1_2
  var direct = parsed.pathname.match(/\/video(-?\d+_\d+)/)

  if (direct) {
    var found = parsePair(direct[1])

    if (found) return finish(found, parsed.hostname, text)
  }

  // /video?z=video-1_2
  var z = parsed.searchParams.get('z') || parsed.searchParams.get('video')

  if (z) {
    var fromQuery = parsePair(String(z).replace(/^video/, ''))

    if (fromQuery) return finish(fromQuery, parsed.hostname, text)
  }

  // /v/-1_2 (vkvideo short form)
  var short = parsed.pathname.match(/\/v\/(-?\d+_\d+)/)

  if (short) {
    var shortPair = parsePair(short[1])

    if (shortPair) return finish(shortPair, parsed.hostname, text)
  }

  return null
}

function finish(pair, host, original) {
  var owner = pair.owner_id
  var video = pair.video_id

  return {
    owner_id: owner,
    video_id: video,
    hash: '',
    host: String(host || 'vk.com').toLowerCase(),
    page_url: 'https://vk.com/video' + owner + '_' + video,
    embed_url: 'https://vk.com/video_ext.php?oid=' + owner + '&id=' + video,
    canonical_key: 'vk:' + owner + '_' + video,
    original: original
  }
}

function isSupported(url) {
  return !!parse(url)
}

/**
 * Build the official embed URL. Only the documented oid/id pair is used; a
 * hash is appended only when the source supplied one.
 */
function embedUrl(ownerId, videoId, hash) {
  var url = 'https://vk.com/video_ext.php?oid=' + parseInt(ownerId, 10) + '&id=' + parseInt(videoId, 10)

  if (hash) url += '&hash=' + encodeURIComponent(hash)

  return url
}

function pageUrl(ownerId, videoId) {
  return 'https://vk.com/video' + parseInt(ownerId, 10) + '_' + parseInt(videoId, 10)
}

function canonicalKey(ownerId, videoId) {
  return 'vk:' + parseInt(ownerId, 10) + '_' + parseInt(videoId, 10)
}

function isVkHost(host) {
  return hostAllowed(host, PAGE_HOSTS) || hostAllowed(host, EMBED_HOSTS)
}

function originOf(url) {
  try {
    var parsed = new URL(url)
    var host = parsed.hostname.toLowerCase()

    if (!isVkHost(host)) return ''

    return parsed.protocol + '//' + host
  }
  catch (e) {
    return ''
  }
}

module.exports = {
  PAGE_HOSTS: PAGE_HOSTS,
  EMBED_HOSTS: EMBED_HOSTS,
  parse: parse,
  isSupported: isSupported,
  embedUrl: embedUrl,
  pageUrl: pageUrl,
  canonicalKey: canonicalKey,
  isVkHost: isVkHost,
  originOf: originOf,
  hostOf: util.hostOf
}

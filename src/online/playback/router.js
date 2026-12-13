/**
 * TVSMART Online - playback router.
 *
 * Decides *how* a source must be opened. A "stream" object is never assumed to
 * be a playable URL: a VK page, an iframe and an MP4 are three different
 * things and confusing them is how plugins end up handing HTML to a video
 * element.
 *
 * Modes:
 *   native_mp4     direct MP4 (progressive)
 *   native_hls     HLS playlist (master or media) - Lampa handles it
 *   native_dash    DASH manifest - only after device support is confirmed
 *   vk_embed       official VK video iframe
 *   partner_embed  official licensed partner iframe
 *   external       open the official page in the platform browser
 *
 * Nothing here plays anything: native.js / vk-embed.js / external.js do that.
 */
'use strict'

var util = require('../core/util')

var MODES = {
  NATIVE_MP4: 'native_mp4',
  NATIVE_HLS: 'native_hls',
  NATIVE_DASH: 'native_dash',
  VK_EMBED: 'vk_embed',
  RUTUBE_EMBED: 'rutube_embed',
  PARTNER_EMBED: 'partner_embed',
  EXTERNAL: 'external'
}

// Only these hosts may ever be loaded into an iframe.
var TRUSTED_EMBED_HOSTS = [
  'vk.com',
  'vkvideo.ru',
  'm.vk.com',
  'ok.ru',
  'rutube.ru'
]

// Media container extensions that the native player can take.
var MEDIA_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'm3u8', 'mpd', 'ts']

function hostAllowed(url, hosts) {
  var host = String(util.hostOf(url) || '').toLowerCase()

  if (!host) return false

  for (var i = 0; i < hosts.length; i++) {
    if (host === hosts[i] || host.slice(-(hosts[i].length + 1)) === '.' + hosts[i]) return true
  }

  return false
}

function isTrustedEmbed(url) {
  return hostAllowed(url, TRUSTED_EMBED_HOSTS)
}

function isDirectMedia(url) {
  var ext = util.extensionOf(url)

  return MEDIA_EXTENSIONS.indexOf(ext) > -1
}

/**
 * DASH support differs wildly between TVs; it is only offered when device
 * support was confirmed. By default we report it as unsupported so it is never
 * auto-selected over a working MP4/HLS.
 */
function dashSupported() {
  try {
    if (typeof window === 'undefined' || !window.MediaSource) return false

    return !!(window.MediaSource.isTypeSupported && (
      window.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d401f"')
    ))
  }
  catch (e) {
    return false
  }
}

/**
 * Describe a stream.
 * @param {object} stream normalized stream
 * @returns {object} {mode, url, embedUrl, pageUrl, type, reasons}
 */
function classify(stream) {
  var out = {
    mode: MODES.EXTERNAL,
    url: '',
    embedUrl: '',
    pageUrl: '',
    type: '',
    reasons: []
  }

  if (!stream) {
    out.reasons.push('поток отсутствует')
    return out
  }

  var url = String(stream.url || '').replace(/^\s+|\s+$/g, '')
  var embed = String(stream.embedUrl || stream.embed_url || '')
  var page = String(stream.pageUrl || stream.page_url || stream.sourceUrl || '')
  var mode = String(stream.playbackMode || stream.playback_mode || stream.mode || '')

  out.url = url
  out.embedUrl = embed
  out.pageUrl = page

  if (mode === 'external' || stream.external === true) {
    out.mode = MODES.EXTERNAL
    out.reasons.push('источник помечен как внешний')
    return out
  }

  if (embed || mode === 'vk_embed' || mode === 'embed' || mode === 'rutube_embed') {
    if (!embed) {
      out.reasons.push('embed-адрес не указан')
      return out
    }

    if (!isTrustedEmbed(embed)) {
      out.reasons.push('домен embed не входит в список доверенных: ' + util.hostOf(embed))
      out.mode = MODES.EXTERNAL
      out.pageUrl = page || embed
      return out
    }

    if (mode === 'rutube_embed') {
      out.mode = MODES.RUTUBE_EMBED
      out.reasons.push('официальный embed-плеер RUTUBE')

      return out
    }

    out.mode = mode === 'partner_embed' ? MODES.PARTNER_EMBED : MODES.VK_EMBED
    out.reasons.push('официальный embed-плеер')

    return out
  }

  if (!url) {
    out.reasons.push('нет адреса потока и нет embed')
    return out
  }

  if (!util.isHttps(url)) {
    out.reasons.push('адрес не HTTPS')
    return out
  }

  var ext = util.extensionOf(url)
  var type = String(stream.type || '').toLowerCase()

  if (type === 'hls' || ext === 'm3u8') {
    out.mode = MODES.NATIVE_HLS
    out.type = 'hls'
    out.reasons.push('HLS-манифест')
    return out
  }

  if (type === 'dash' || ext === 'mpd') {
    out.type = 'dash'

    if (dashSupported()) {
      out.mode = MODES.NATIVE_DASH
      out.reasons.push('DASH поддерживается устройством')
    }
    else {
      out.mode = MODES.EXTERNAL
      out.pageUrl = page || url
      out.reasons.push('DASH не подтверждён на этом устройстве')
    }

    return out
  }

  if (type === 'mp4' || type === 'movie' || isDirectMedia(url)) {
    out.mode = MODES.NATIVE_MP4
    out.type = 'mp4'
    out.reasons.push('прямой видеофайл')
    return out
  }

  out.mode = MODES.EXTERNAL
  out.reasons.push('формат не распознан как видеофайл')
  out.pageUrl = page || url

  return out
}

function isNative(mode) {
  return mode === MODES.NATIVE_MP4 || mode === MODES.NATIVE_HLS || mode === MODES.NATIVE_DASH
}

function isEmbed(mode) {
  return mode === MODES.VK_EMBED || mode === MODES.RUTUBE_EMBED || mode === MODES.PARTNER_EMBED
}

module.exports = {
  MODES: MODES,
  TRUSTED_EMBED_HOSTS: TRUSTED_EMBED_HOSTS,
  classify: classify,
  isNative: isNative,
  isEmbed: isEmbed,
  isTrustedEmbed: isTrustedEmbed,
  isDirectMedia: isDirectMedia,
  dashSupported: dashSupported
}

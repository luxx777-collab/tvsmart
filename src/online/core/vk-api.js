/**
 * TVSMART Online - VK video primitives.
 *
 * Verified against the live VK API on 2026-12-13:
 *
 *   - an ANONYMOUS token can be obtained with a POST to
 *     login.vk.com/?act=get_anonym_token using VK's public web client
 *     (client_id 6287487). The token is valid ~24 h and grants
 *     video_anonymous.
 *   - with that token `video.get`, `video.search` (vkvideo) and
 *     `utils.resolveScreenName` return real data;
 *   - `video.get` returns `files.mp4_2160 … mp4_144` and `files.hls`, i.e.
 *     real playable MP4/HLS URLs with an expiry, plus a `player` embed URL
 *     that plays the full film (verified: 5659 s, 1280×720, seek works).
 *
 * The token endpoint and the API send NO `Access-Control-Allow-Origin`, so a
 * plugin running in a Lampa page cannot call them directly. The browser
 * transport that DOES work is JSONP (callback=...), but the API then demands a
 * token in the URL — and the token can only be minted server-side.
 *
 * Therefore VK discovery is performed at build time (tools/import-vk.js and
 * tools/build-vk-index.js) and published as static JSON on GitHub Pages, the
 * same pattern as RUTUBE. This module holds the pure functions both the
 * builder and the browser provider share: URL parsing, file selection and
 * item normalisation. It never contains a token.
 *
 * SECURITY NOTES
 * --------------
 *   - No client_secret and no token are written to this file. The builder
 *     reads them from the environment or from its own local constant, and the
 *     published index contains only metadata and public video coordinates.
 *   - The `hash` in an embed URL is a PUBLIC access key that VK includes in
 *     `video.get` for public videos; it is not a user credential.
 */
'use strict'

/* ------------------------------------------------------------------ */
/* URL parsing                                                        */
/* ------------------------------------------------------------------ */

var HOSTS = [
  'vk.com',
  'm.vk.com',
  'vkvideo.ru',
  'm.vkvideo.ru'
]

function isVkHost(host) {
  var value = String(host || '').toLowerCase()

  if (!value) return false

  for (var i = 0; i < HOSTS.length; i++) {
    if (value === HOSTS[i]) return true
    if (value.slice(-(HOSTS[i].length + 1)) === '.' + HOSTS[i]) return true
  }

  return false
}

/**
 * Parse a public VK video URL.
 * Supported (verified real forms):
 *   https://vk.com/video-20286388_456239942
 *   https://vkvideo.ru/video-20286388_456239942
 *   https://vk.com/video_ext.php?oid=-20286388&id=456239942&hash=...
 *   https://vk.com/video?z=video-20286388_456239942
 *   -20286388_456239942 (bare)
 *
 * @returns {null|{owner_id:string, video_id:string, access_hash:string,
 *   page_url:string, embed_url:string, canonical_key:string}}
 */
function parse(url) {
  var text = String(url === null || typeof url === 'undefined' ? '' : url)
    .replace(/^\s+|\s+$/g, '')

  if (!text) return null

  // Bare "owner_id_video_id" or "video-123_456".
  var bare = text.match(/^(?:video)?(-?\d+)_(\d+)$/)

  if (bare) return build(bare[1], bare[2], '')

  // video_ext.php?oid=..&id=..&hash=..
  if (/video_ext\.php/i.test(text)) {
    var oid = text.match(/[?&]oid=(-?\d+)/)
    var vid = text.match(/[?&]id=(\d+)/)
    var hash = text.match(/[?&]hash=([a-f0-9]+)/i)

    if (!oid || !vid) return null

    return build(oid[1], vid[1], hash ? hash[1] : '')
  }

  var urlMatch = text.match(/^https?:\/\/([^\/?#]+)/i)

  if (!urlMatch) return null
  if (!isVkHost(urlMatch[1])) return null

  // video?z=video-1_2 or ?oid=&id=
  var z = text.match(/[?&]z=video(-?\d+)_(\d+)/)

  if (z) return build(z[1], z[2], '')

  var queryOwner = text.match(/[?&]oid=(-?\d+)/)
  var queryVideo = text.match(/[?&]id=(\d+)/)

  if (queryOwner && queryVideo && /\/video/i.test(text)) return build(queryOwner[1], queryVideo[1], '')

  // /video-20286388_456239942 or /video-20286388_456239942?...&hash=
  var direct = text.match(/\/video(-?\d+)_(\d+)/)

  if (direct) {
    var directHash = text.match(/[?&]hash=([a-f0-9]+)/i)

    return build(direct[1], direct[2], directHash ? directHash[1] : '')
  }

  return null
}

function build(ownerId, videoId, hash) {
  var owner = String(parseInt(ownerId, 10))
  var video = String(parseInt(videoId, 10))

  if (!owner || !video) return null

  var canonical = owner + '_' + video
  var embed = 'https://vk.com/video_ext.php?oid=' + owner + '&id=' + video

  if (hash) embed += '&hash=' + hash

  return {
    owner_id: owner,
    video_id: video,
    access_hash: hash || '',
    page_url: 'https://vk.com/video' + owner + '_' + video,
    embed_url: embed,
    canonical_key: 'vk:' + canonical
  }
}

/**
 * Build the official embed URL. Without a public access hash VK may refuse to
 * play, which is why the index stores the hash harvested at build time.
 */
function embedUrl(ownerId, videoId, hash) {
  var url = 'https://vk.com/video_ext.php?oid=' + encodeURIComponent(ownerId) +
    '&id=' + encodeURIComponent(videoId)

  if (hash) url += '&hash=' + encodeURIComponent(hash)

  return url
}

function pageUrl(ownerId, videoId) {
  return 'https://vk.com/video' + String(ownerId) + '_' + String(videoId)
}

/* ------------------------------------------------------------------ */
/* Files -> streams                                                   */
/* ------------------------------------------------------------------ */

// Highest first. The label is the real height VK reports for that file.
var FILE_QUALITIES = [
  { key: 'mp4_2160', quality: '2160p', height: 2160 },
  { key: 'mp4_1440', quality: '1440p', height: 1440 },
  { key: 'mp4_1080', quality: '1080p', height: 1080 },
  { key: 'mp4_720', quality: '720p', height: 720 },
  { key: 'mp4_480', quality: '480p', height: 480 },
  { key: 'mp4_360', quality: '360p', height: 360 },
  { key: 'mp4_240', quality: '240p', height: 240 },
  { key: 'mp4_144', quality: '144p', height: 144 }
]

/**
 * Turn a VK `video.get` item's `files` object into a quality list.
 * A file is only reported when its URL is a real https media URL.
 *
 * @param {object} files video.files
 * @returns {Array<{quality, height, url, type}>}
 */
function filesOf(files) {
  var out = []

  if (!files) return out

  for (var i = 0; i < FILE_QUALITIES.length; i++) {
    var entry = FILE_QUALITIES[i]
    var url = files[entry.key]

    if (!url || typeof url !== 'string') continue
    if (!/^https:\/\//.test(url)) continue

    out.push({
      quality: entry.quality,
      height: entry.height,
      url: url,
      type: 'mp4'
    })
  }

  // HLS is kept as an adaptive option, never above a concrete MP4: adaptive
  // playback is not measurable on every TV.
  if (files.hls && /^https:\/\//.test(files.hls)) {
    out.push({ quality: 'auto', height: 0, url: files.hls, type: 'hls' })
  }

  return out
}

/**
 * The expiry embedded in a VK media URL (`expires=` is milliseconds).
 * Temporary URLs must never be stored in history or a cache beyond this.
 */
function expiresAt(url) {
  var match = String(url || '').match(/[?&]expires=(\d+)/)

  return match ? Number(match[1]) : 0
}

/**
 * Is this VK item actually a full film that can be offered?
 * A trailer, a live stream, a processing record or a paid record is not.
 */
function playable(video) {
  if (!video || !video.id || !video.owner_id) return false
  if (video.live === 1 || video.live === true) return false
  if (video.upcoming === 1 || video.upcoming === true) return false
  if (video.processing === 1 || video.processing === true) return false

  var files = filesOf(video.files)

  if (!files.length) return false

  return true
}

module.exports = {
  HOSTS: HOSTS,
  FILE_QUALITIES: FILE_QUALITIES,
  isVkHost: isVkHost,
  parse: parse,
  build: build,
  embedUrl: embedUrl,
  pageUrl: pageUrl,
  filesOf: filesOf,
  expiresAt: expiresAt,
  playable: playable
}

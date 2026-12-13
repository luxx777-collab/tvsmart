/**
 * TVSMART Online - device capabilities.
 *
 * What a stream needs is a property of the stream (container, video codec,
 * audio codec). What the device can do is a property of the browser. Mixing
 * the two is how a plugin hands an HEVC MP4 to a TV that only decodes H.264.
 *
 * Everything here is best-effort and never throws: an old TV browser without
 * MediaSource must still get a usable answer ("unknown"), not an exception.
 */
'use strict'

var CODECS = {
  h264: 'video/mp4; codecs="avc1.4d401f"',
  h265: 'video/mp4; codecs="hvc1.1.6.L93.B0"',
  vp9: 'video/webm; codecs="vp9"',
  av1: 'video/mp4; codecs="av01.0.05M.08"',
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  mp3: 'audio/mpeg',
  opus: 'audio/webm; codecs="opus"',
  ac3: 'audio/mp4; codecs="ac-3"'
}

function hasMediaSource() {
  try {
    return typeof window !== 'undefined' && !!window.MediaSource &&
      typeof window.MediaSource.isTypeSupported === 'function'
  }
  catch (e) {
    return false
  }
}

function canPlayType(mime) {
  try {
    if (typeof document === 'undefined' || !document.createElement) return ''

    var video = document.createElement('video')

    if (!video || typeof video.canPlayType !== 'function') return ''

    return video.canPlayType(mime) || ''
  }
  catch (e) {
    return ''
  }
}

/**
 * Is a codec supported by the current device?
 *
 * @param {string} codec h264|h265|vp9|av1|aac|mp3|opus|ac3
 * @returns {string} 'probably' | 'maybe' | 'no' | 'unknown'
 */
function support(codec) {
  var mime = CODECS[String(codec || '').toLowerCase()]

  if (!mime) return 'unknown'

  if (hasMediaSource()) {
    try {
      if (window.MediaSource.isTypeSupported(mime)) return 'probably'
    }
    catch (e) { /* fall through to canPlayType */ }
  }

  var result = canPlayType(mime)

  if (result === 'probably' || result === 'maybe') return result
  if (result === '') return 'unknown'

  return 'no'
}

function supports(codec) {
  return support(codec) === 'probably' || support(codec) === 'maybe'
}

/**
 * Describe what this device can play, for diagnostics and for choosing between
 * renditions.
 */
function probe() {
  return {
    mediaSource: hasMediaSource(),
    h264: support('h264'),
    h265: support('h265'),
    vp9: support('vp9'),
    av1: support('av1'),
    aac: support('aac'),
    ac3: support('ac3'),
    opus: support('opus')
  }
}

/**
 * Can this device play a given native stream? Used to avoid offering a
 * rendition the TV will refuse, and to explain the refusal honestly.
 *
 * @param {object} stream
 * @returns {{ok:boolean, reason:string}}
 */
function stream(stream) {
  if (!stream) return { ok: false, reason: 'поток отсутствует' }

  var mode = String(stream.playbackMode || stream.playback_mode || '').toLowerCase()
  var type = String(stream.type || '').toLowerCase()

  if (mode === 'native_dash' || type === 'dash') {
    return supports('h264')
      ? { ok: true, reason: '' }
      : { ok: false, reason: 'DASH/H.264 не подтверждён на этом устройстве' }
  }

  if (/embed|external/.test(mode) || type === 'embed') {
    // An embed is played by the provider's own player, not by our decoder.
    return { ok: true, reason: '' }
  }

  if (mode === 'native_hls' || type === 'hls') {
    var nativeHls = canPlayType('application/vnd.apple.mpegurl')
    var hlsJs = typeof window !== 'undefined' && !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported())

    if (nativeHls || hlsJs) return { ok: true, reason: '' }

    return { ok: false, reason: 'HLS не поддерживается: нет ни native HLS, ни hls.js' }
  }

  // Progressive MP4: the container is universal, the codec is not.
  if (stream.videoCodec && stream.videoCodec !== 'h264' && !supports(stream.videoCodec)) {
    return { ok: false, reason: 'видеокодек ' + stream.videoCodec + ' не поддерживается' }
  }

  if (stream.audioCodec && stream.audioCodec !== 'aac' && stream.audioCodec !== 'mp3' && !supports(stream.audioCodec)) {
    return { ok: false, reason: 'аудиокодек ' + stream.audioCodec + ' не поддерживается' }
  }

  return { ok: true, reason: '' }
}

module.exports = {
  CODECS: CODECS,
  support: support,
  supports: supports,
  probe: probe,
  stream: stream,
  hasMediaSource: hasMediaSource
}

/**
 * TVSMART Online - quality preferences.
 *
 * Turns a user preference into a numeric target and a hard ceiling. The
 * preference names match the settings UI exactly, so this module is the single
 * place that understands what they mean.
 *
 *   best / auto     no ceiling
 *   1080p           up to 1080p
 *   720p            up to 720p
 *   480p            up to 480p
 *   saver           up to 720p, and lower once on metered devices
 *
 * "not above 1080p" is a ceiling, not an equality: when only 720p exists, 720p
 * is the right answer, not "no source".
 */
'use strict'

var util = require('./util')

var PREFERENCES = {
  best: { max: 0, target: 0 },
  auto: { max: 0, target: 0 },
  '1080p': { max: 1080, target: 1080 },
  '720p': { max: 720, target: 720 },
  '480p': { max: 480, target: 480 },
  saver: { max: 720, target: 480 }
}

function resolve(preference) {
  var key = String(preference || 'best').toLowerCase().trim()

  if (!PREFERENCES[key]) key = 'best'

  return {
    key: key,
    max: PREFERENCES[key].max,
    target: PREFERENCES[key].target
  }
}

/**
 * Filter streams by the hard ceiling. Streams with no known height pass: they
 * are not evidence of a too-high quality.
 */
function allowed(streams, preference) {
  var pref = resolve(preference)
  var list = []

  if (!pref.max) return (streams || []).slice()

  for (var i = 0; i < (streams || []).length; i++) {
    var height = util.qualityRank(streams[i] && streams[i].quality)

    if (!height || height <= pref.max) list.push(streams[i])
  }

  return list
}

function heightOf(stream) {
  return util.qualityRank(stream && stream.quality)
}

/**
 * Choose the stream that best matches the preference.
 *
 * Rules:
 *  - never above the ceiling;
 *  - prefer the closest height to the target;
 *  - on a tie prefer the higher bitrate;
 *  - if every stream is above the ceiling, return null: the user asked not to
 *    exceed it, and silently downscaling is different from being told.
 *
 * @returns {object|null}
 */
function pick(streams, preference) {
  var pref = resolve(preference)
  var usable = []

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]
    var height = heightOf(stream)

    if (pref.max && height && height > pref.max) continue

    usable.push({ stream: stream, height: height })
  }

  if (!usable.length) return null

  var target = pref.target

  usable.sort(function (a, b) {
    if (target) {
      var da = Math.abs((a.height || 0) - target)
      var db = Math.abs((b.height || 0) - target)

      if (da !== db) return da - db
    }

    if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0)

    return (Number(b.stream.bandwidth) || 0) - (Number(a.stream.bandwidth) || 0)
  })

  return usable[0].stream
}

/**
 * Human label for a preference, used in the menu.
 */
function label(preference) {
  var pref = resolve(preference)

  if (pref.key === 'best' || pref.key === 'auto') return 'Максимальное качество'
  if (pref.key === 'saver') return 'Экономия трафика (до 720p, цель 480p)'

  return 'Не выше ' + pref.key
}

module.exports = {
  PREFERENCES: PREFERENCES,
  resolve: resolve,
  allowed: allowed,
  pick: pick,
  label: label,
  heightOf: heightOf
}

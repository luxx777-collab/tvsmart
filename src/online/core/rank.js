/**
 * TVSMART Online - stream ranking.
 *
 * Weights are fixed by the product spec:
 *   30% successful playback history
 *   20% speed
 *   20% audio (voice) match
 *   15% quality
 *   10% no ads
 *    5% previously chosen stream
 *
 * Every component is normalized to 0..1 and the final score is 0..1.
 * Nothing here is random: the same input always produces the same order.
 */
'use strict'

var util = require('./util')

var WEIGHTS = {
  success: 0.30,
  speed: 0.20,
  audio: 0.20,
  quality: 0.15,
  ads: 0.10,
  previous: 0.05
}

function qualityScore(label, preferred) {
  var height = util.qualityRank(label)

  if (!height) return 0.5

  var base

  if (height >= 2000) base = 1
  else if (height >= 1000) base = 0.9
  else if (height >= 700) base = 0.75
  else if (height >= 460) base = 0.55
  else if (height >= 340) base = 0.4
  else base = 0.25

  if (!preferred || preferred === 'best' || preferred === 'auto') return base

  var wanted = util.qualityRank(preferred)

  if (!wanted) return base

  var closeness = Math.abs(height - wanted)

  if (closeness <= 50) return 1
  if (closeness <= 250) return 0.8
  if (closeness <= 500) return 0.6

  return Math.max(0.2, base * 0.7)
}

function successScore(stats) {
  if (!stats) return 0.6

  var ok = Number(stats.ok) || 0
  var fail = Number(stats.fail) || 0

  if (!ok && !fail) return 0.6
  if (!ok) return 0.15

  return util.clamp(ok / (ok + fail), 0, 1)
}

function speedScore(ms) {
  if (!ms || ms <= 0) return 0.6

  if (ms <= 900) return 1
  if (ms >= 9000) return 0

  return util.clamp(1 - (ms - 900) / 8100, 0, 1)
}

function audioScore(stream, preferred, lastVoice) {
  var voice = String(stream.voice || '')
  var original = stream.original === true || /оригинал|original|eng|en\b/i.test(voice)
  var score

  if (preferred === 'original') score = original ? 1 : 0.3
  else score = 0.85

  if (lastVoice && voice && util.normalizeTitle(voice) === util.normalizeTitle(lastVoice)) {
    score = Math.min(1, score + 0.15)
  }

  return score
}

function previousScore(stream, context) {
  if (!context) return 0

  if (context.lastStreamId && stream.id && stream.id === context.lastStreamId) return 1

  // Older history (1.1.0) knew the played URL; new history deliberately does
  // not store temporary links, so this branch is only a compatibility match.
  if (context.lastUrl && stream.url && stream.url === context.lastUrl) return 1

  return 0
}

/**
 * Rank streams.
 * @param {Array} streams
 * @param {object} context {quality, voice, lastStreamId, lastUrl, lastVoice, stats}
 * @returns {Array} sorted copies with .rank {score, percent, parts}
 */
function rank(streams, context) {
  context = context || {}

  var quality = context.quality || 'best'
  var voice = context.voice || 'any'
  var stats = context.stats || {}
  var list = []

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = util.assign({}, streams[i])
    var key = String(stream.provider || '') + '|' + String(stream.id || stream.url || '').slice(0, 180)
    var entry = stats[key] || null

    var parts = {
      success: successScore(entry),
      speed: speedScore(entry && entry.avg ? entry.avg : stream.probeMs),
      audio: audioScore(stream, voice, context.lastVoice),
      quality: qualityScore(stream.quality, quality),
      ads: stream.ads ? 0 : 1,
      previous: previousScore(stream, context)
    }

    var score = 0

    for (var name in WEIGHTS) {
      if (Object.prototype.hasOwnProperty.call(WEIGHTS, name)) score += WEIGHTS[name] * parts[name]
    }

    stream.rank = {
      score: Math.round(score * 1000) / 1000,
      percent: Math.round(score * 100),
      parts: parts
    }

    list.push(stream)
  }

  list.sort(function (a, b) {
    if (b.rank.score !== a.rank.score) return b.rank.score - a.rank.score

    var qa = util.qualityRank(a.quality)
    var qb = util.qualityRank(b.quality)

    if (qb !== qa) return qb - qa

    return (a.probeMs || 99999) - (b.probeMs || 99999)
  })

  return list
}

function explain(stream) {
  if (!stream || !stream.rank) return ''

  var parts = stream.rank.parts

  return 'успех ' + Math.round(parts.success * 100) + '% · ' +
    'скорость ' + Math.round(parts.speed * 100) + '% · ' +
    'озвучка ' + Math.round(parts.audio * 100) + '% · ' +
    'качество ' + Math.round(parts.quality * 100) + '% · ' +
    'без рекламы ' + Math.round(parts.ads * 100) + '% · ' +
    'прошлый выбор ' + Math.round(parts.previous * 100) + '%'
}

module.exports = {
  WEIGHTS: WEIGHTS,
  rank: rank,
  explain: explain,
  qualityScore: qualityScore
}

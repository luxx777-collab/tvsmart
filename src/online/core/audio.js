/**
 * TVSMART Online - audio track handling.
 *
 * A voice is identified by a stable id when the provider supplies one. The
 * display name is a fallback only: the same studio is spelled differently
 * across releases ("HDrezka", "HDrezka Studio", "HDrezka Studio (Дубляж)"),
 * and the array order is not an identity at all.
 *
 * Preferences understood by the plugin:
 *
 *   any            any available voice
 *   original       the original language track
 *   ru             prefer Russian
 *   <voice name>   a specific studio remembered by the user
 */
'use strict'

var util = require('./util')

function norm(value) {
  return util.normalizeTitle(value)
}

function isRussian(value) {
  var text = String(value || '').toLowerCase()

  if (/^(ru|rus|russian|рус)$/.test(text)) return true

  return /русск|дубляж|дублирован|многоголос|одноголос|двухголос|любительск|закадров/.test(text)
}

function isOriginal(stream) {
  if (!stream) return false

  if (stream.original === true) return true

  var lang = String(stream.voiceLang || stream.voice_lang || '').toLowerCase()
  var name = String(stream.voice || '')

  if (lang === 'en' || lang === 'eng' || lang === 'english') return true

  return /оригинал|original/i.test(name)
}

/**
 * Describe every voice in a stream list. The key is a stable voice id when one
 * exists, else the normalized name; the label is what the user sees.
 *
 * @param {Array} streams
 * @returns {Array} [{id, name, language, original, count}]
 */
function voices(streams) {
  var order = []
  var map = {}

  for (var i = 0; i < (streams || []).length; i++) {
    var stream = streams[i]
    var name = String(stream.voice || 'Оригинал')
    var id = String(stream.voiceId || stream.voice_id || norm(name) || 'original')

    if (!map[id]) {
      map[id] = {
        id: id,
        name: name,
        language: String(stream.voiceLang || stream.voice_lang || ''),
        original: isOriginal(stream),
        count: 0
      }

      order.push(id)
    }

    map[id].count++
  }

  var list = []

  for (var v = 0; v < order.length; v++) list.push(map[order[v]])

  return list
}

/**
 * Does a stream satisfy the audio preference?
 */
function matches(stream, preference) {
  var pref = String(preference || 'any').toLowerCase().trim()

  if (!pref || pref === 'any') return true

  var name = String(stream && stream.voice || '')
  var id = String(stream && (stream.voiceId || stream.voice_id) || '')
  var lang = String(stream && (stream.voiceLang || stream.voice_lang) || '')

  if (pref === 'original') return isOriginal(stream)

  if (pref === 'ru' || pref === 'russian') return isRussian(name) || /^(ru|rus)$/.test(lang.toLowerCase())

  // A specific remembered studio: match the stable id first, then the name.
  if (id && id.toLowerCase() === pref) return true

  return norm(name) === norm(pref)
}

/**
 * Select the best stream for a voice preference, keeping the quality order of
 * the input. Returns the first matching stream, or null when the voice is
 * simply not available (the caller warns the user instead of substituting a
 * different voice silently).
 */
function pick(streams, preference) {
  for (var i = 0; i < (streams || []).length; i++) {
    if (matches(streams[i], preference)) return streams[i]
  }

  return null
}

/**
 * When moving to the next episode, keep the same voice by id or by name.
 * A missing voice is reported, never replaced by index.
 */
function carryOver(previousVoiceId, previousVoice, streams) {
  var list = streams || []
  var wanted = String(previousVoiceId || '')

  if (wanted) {
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].voiceId || list[i].voice_id || '') === wanted) return list[i]
    }
  }

  var wantedName = norm(previousVoice)

  if (wantedName) {
    for (var j = 0; j < list.length; j++) {
      if (norm(list[j].voice) === wantedName) return list[j]
    }
  }

  return null
}

module.exports = {
  voices: voices,
  matches: matches,
  pick: pick,
  carryOver: carryOver,
  isOriginal: isOriginal,
  isRussian: isRussian
}

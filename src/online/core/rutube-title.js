/**
 * TVSMART Online - RUTUBE title parser.
 *
 * RUTUBE titles are written by uploaders, not by an API schema, so the shapes
 * are messy but repetitive. Verified real examples (2026-12-13):
 *
 *   "Бриллиантовая рука (комедия, реж. Леонид Гайдай, 1968 г.)"
 *   "Бриллиантовая рука (4К, комедия, реж. Леонид Гайдай, 1968 г.)"
 *   "Операция «Ы» и другие приключения Шурика (комедия, реж. ..., 1965 г.)"
 *   "Москва слезам не верит, 1 серия (драма, реж. ..., 1979 г.)"
 *   "Отель Элеон, 1 сезон, 2 серия | START"
 *   "Во все тяжкие – 1 сезон 1 серия / Breaking Bad"
 *   "Во все тяжкие 1 сезон 1 серия \"Пилот\""
 *   "Кухня | Сезон 1 | Серия 1 - 5"
 *   "Интерстеллар | Interstellar (2014, 4K)"
 *
 * Strategy: detect the season/episode marker first and remove exactly the
 * matched fragment; then strip the parenthetical genre block, split a
 * slash/pipe-separated original title, drop a trailing episode name in quotes,
 * and finally strip wrapping quotes. Nothing is guessed: a missing piece stays
 * empty.
 *
 * A "1 - 5" range is a compilation of several episodes in one record. Per the
 * spec it is flagged, never split into separate episodes without timecodes.
 *
 * ES5 on purpose: this file is bundled into online.js for old TV browsers and
 * is also required by the Node index builder.
 */
'use strict'

function cleanTitle(raw) {
  return String(raw === null || typeof raw === 'undefined' ? '' : raw)
    .replace(/[\u00ab\u00bb\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

/**
 * Strip wrapping quotes and leftover separators from a parsed title.
 */
function polish(value) {
  var text = cleanTitle(value)

  // Wrapping quotes: "Фильм", «Фильм»
  text = text.replace(/^"+\s*/, '').replace(/\s*"+$/, '')

  // Leftover separators at the edges: ", ", " - ", "–"
  text = text.replace(/^[\s,;:\-\u2013\u2014|\/]+/, '').replace(/[\s,;:\-\u2013\u2014|\/]+$/, '')

  return cleanTitle(text)
}

var SEASON_PATTERNS = [
  { re: /S(\d{1,2})\s*[._-]?\s*E(\d{1,3})/i, season: 1, episode: 2 },
  { re: /(\d{1,2})\s*[xх]\s*(\d{1,3})/, season: 1, episode: 2 },
  { re: /(\d{1,2})\s*сезон[а-я]*[\s,|]*(\d{1,3})\s*сери[яи]/i, season: 1, episode: 2 },
  { re: /сезон\s*(\d{1,2})[\s,|]*сери[яи]\s*(\d{1,3})/i, season: 1, episode: 2 }
]

function parseRutubeTitle(raw) {
  var text = cleanTitle(raw)
  var out = {
    title: '',
    original_title: '',
    year: 0,
    season: 0,
    episode: 0,
    is_compilation: false
  }

  if (!text) return out

  /* 1. Season / episode from the whole title. */

  var matched = ''

  for (var s = 0; s < SEASON_PATTERNS.length; s++) {
    var pattern = SEASON_PATTERNS[s]
    var found = text.match(pattern.re)

    if (!found) continue

    out.season = Number(found[pattern.season]) || 0
    out.episode = Number(found[pattern.episode]) || 0
    matched = found[0]
    break
  }

  if (!matched) {
    var onlyEpisode = text.match(/(\d{1,3})\s*(?:сери[яи]|эпизод|episode)/i)

    if (onlyEpisode) {
      out.episode = Number(onlyEpisode[1]) || 0
      matched = onlyEpisode[0]
    }
  }

  if (/(\d{1,3})\s*[-\u2013\u2014]\s*(\d{1,3})\s*сери[яи]/i.test(text) ||
      /сери[яи]\s*(\d{1,3})\s*[-\u2013\u2014]\s*(\d{1,3})/i.test(text)) {
    out.is_compilation = true
  }

  /* 2. Remove exactly the season/episode marker (and its leading comma). */

  if (matched) {
    var index = text.indexOf(matched)

    if (index > -1) {
      text = (text.slice(0, index) + ' ' + text.slice(index + matched.length))
        .replace(/[\s,;]+\s*$/, '')
    }
  }

  /* 3. Split off the parenthetical block(s) and read a year from them. */

  var paren = text.match(/\(([^)]*)\)/)

  if (paren) {
    text = text.slice(0, text.indexOf('('))

    var yearInParen = paren[1].match(/(1[89]\d{2}|20\d{2})/)

    if (yearInParen) out.year = Number(yearInParen[1])
  }

  /* 4. Original title: "Русское / Original" or "Русское | Original". */

  var originalCandidate = ''
  var separator = text.match(/\s+[\/|]\s+/)

  if (separator) {
    var at = text.indexOf(separator[0])
    var left = cleanTitle(text.slice(0, at))
    var right = cleanTitle(text.slice(at + separator[0].length))

    text = left

    if (right && /[a-z]/i.test(right) && !/[\u0400-\u04ff]/.test(right)) originalCandidate = polish(right)
  }
  else if (text.indexOf('|') > -1) {
    var parts = text.split('|')
    var cleaned = []

    for (var p = 0; p < parts.length; p++) {
      var value = cleanTitle(parts[p])

      if (value) cleaned.push(value)
    }

    text = cleaned[0] || ''

    for (var i = 1; i < cleaned.length; i++) {
      var part = cleaned[i]

      if (/^(start|hd|fullhd|4k|uhd|оригинал|original)$/i.test(part)) continue
      if (/сезон|сери[яи]/i.test(part)) continue

      if (!originalCandidate && /[a-z]/i.test(part) && !/[\u0400-\u04ff]/.test(part)) {
        originalCandidate = polish(part)
      }
    }
  }

  /* 5. Drop a trailing quoted episode name: ... 1 серия "Пилот". */

  text = text.replace(/\s+"[^"]*"\s*$/, ' ')

  /* 6. Year fallback outside the parentheses. */

  if (!out.year) {
    var bareYear = text.match(/(?:^|[\s|,])((?:1[89]|20)\d{2})(?=$|[\s|,)])/)

    if (bareYear) {
      out.year = Number(bareYear[1])
      text = text.replace(bareYear[0], ' ')
    }
  }

  out.title = polish(text)
  out.original_title = originalCandidate

  return out
}

/**
 * Group key for a serial: its clean title without episode numbers.
 */
function seriesTitle(raw) {
  return parseRutubeTitle(raw).title || cleanTitle(raw)
}

module.exports = {
  cleanTitle: cleanTitle,
  polish: polish,
  parse: parseRutubeTitle,
  seriesTitle: seriesTitle
}

/**
 * TVSMART Online - title parser.
 *
 * Turns raw community/archive titles into structured fields:
 *
 *   "Название фильма (2020)"            -> title, year
 *   "Название фильма 2020 HD"           -> title, year, quality_hint
 *   "Название / Original Title (2020)"  -> title, original_title, year
 *   "Название фильма | 2020 | Комедия"  -> title, year, genres
 *   "Название фильма 1 сезон 3 серия"   -> title, season, episode
 *   "Название фильма S01E03"            -> title, season, episode
 *   "Фильм 1968 FULL HD 1080p"          -> title, year, quality_hint
 *
 * Rules that matter:
 *   - raw_title is always preserved;
 *   - significant numbers stay in the title: "1917", "2012", "Брат 2",
 *     "Один дома 2" are films, not years/parts;
 *   - a year comes from a bracketed group, a pipe field, or a standalone
 *     4-digit token; if removing that token empties the title, the number
 *     was the title ("1917"), not a year;
 *   - hints (quality/voice/language) are taken from the title part only, so
 *     "Название / Original Title" never loses the word "Original";
 *   - ё/е, quotes, case and repeated spaces are normalized.
 *
 * Note on word boundaries: JavaScript's \b is ASCII-only, so a Cyrillic word
 * never has a "boundary" at its edge. All patterns below use explicit
 * (^|[\s(]) / ([\s)]|$) guards instead of \b.
 */
'use strict'

var util = require('./util')

var QUALITY_WORD = '2160p|1440p|1080p|1080i|720p|576p|540p|480p|360p|240p|4k|uhd|full[\\s-]*hd|fullhd|fhd|hdrip|bdrip|brrip|webrip|web[\\s-]*dl|hdtv|dvdrip|dvd[\\s-]*rip|bluray|blu[\\s-]*ray|hd|sd'
var VOICE_WORD = 'дубляж|дублированный|многоголосый|многоголосный|двухголосый|одноголосый|профессиональный|любительский|оригинал|original|mvo|dvo|avo'
var LANGUAGE_WORD = 'rus|eng|укр|ukr|субтитры|subtitles|русский|английский'

var GENRES = [
  'комедия', 'драма', 'боевик', 'триллер', 'ужасы', 'фантастика', 'фэнтези',
  'мелодрама', 'детектив', 'приключения', 'анимация', 'документальный',
  'криминал', 'военный', 'вестерн', 'семейный', 'музыка', 'история',
  'биография', 'спорт', 'нуар', 'короткометражка', 'немое кино'
]

/**
 * Build a regex with two guard groups:
 *   match[1] = left edge, match[2] = the whole token, match[3..] = own groups
 */
function token(word) {
  return new RegExp('(^|[\\s(\\[|,;:/])((?:' + word + '))(?=$|[\\s)\\]|,;:/.!])', 'i')
}

/**
 * Build a regex where the token itself has capture groups.
 * match[1] = left edge, match[2] = whole token, match[3..] = own groups
 */
function tokenGroups(inner) {
  return new RegExp('(^|[\\s(\\[|,;:/])((?:' + inner + '))(?=$|[\\s)\\]|,;:/.!])', 'i')
}

function isYear(value) {
  var year = parseInt(value, 10)

  return !isNaN(year) && year >= 1870 && year <= 2100
}

function collapse(value) {
  return String(value || '')
    .replace(/[\u00ab\u00bb\u201c\u201d\u2033\u201e]/g, '"')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

function trimSeparators(value) {
  return String(value || '')
    .replace(/^[\s\-–—:|,;.\/]+/, '')
    .replace(/[\s\-–—:|,;.\/]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^\s+|\s+$/g, '')
}

/**
 * Is this text a usable title? A group of separators is not, but digits are:
 * "1917" is a film.
 */
function usable(value) {
  return trimSeparators(value).length > 0
}

/**
 * Remove the first matching hint token and return its value.
 */
function takeHint(box, regex) {
  var match = box.text.match(regex)

  if (!match) return ''

  var value = String(match[2]).toLowerCase()

  box.text = trimSeparators(box.text.replace(match[0], ' '))

  return value
}

/**
 * Remove all occurrences of a repeated hint and return every value found.
 */
function takeHints(box, regex) {
  var values = []
  var guard = 0

  while (guard++ < 8) {
    var value = takeHint(box, regex)

    if (!value) break

    values.push(value.replace(/[\s]+/g, ''))
  }

  return values
}

/**
 * "FULL HD 1080p" -> "1080p": an explicit height is more useful than a word.
 */
function bestQualityHint(values) {
  var best = ''

  for (var i = 0; i < values.length; i++) {
    if (/^(2160p|1440p|1080p|1080i|720p|576p|540p|480p|360p|240p)$/.test(values[i])) return values[i]
    if (!best) best = values[i]
  }

  return best
}

function parse(raw) {
  var rawTitle = String(raw === null || typeof raw === 'undefined' ? '' : raw)
  var result = {
    raw_title: rawTitle,
    title: '',
    original_title: '',
    title_norm: '',
    year: '',
    season: 0,
    episode: 0,
    quality_hint: '',
    voice_hint: '',
    language_hint: '',
    genres: [],
    is_series: false
  }

  var box = { text: collapse(rawTitle) }

  if (!box.text) return result

  /* 1. Season / episode ------------------------------------------------ */

  var seriesPatterns = [
    { re: tokenGroups('S(\\d{1,2})[\\s._-]*E(\\d{1,3})'), season: 3, episode: 4 },
    { re: tokenGroups('(\\d{1,2})[xх](\\d{1,3})'), season: 3, episode: 4 },
    { re: tokenGroups('(\\d{1,2})\\s*сезон\\s*(\\d{1,3})\\s*сери[яи]'), season: 3, episode: 4 },
    { re: tokenGroups('сезон\\s*(\\d{1,2})\\s*сери[яи]\\s*(\\d{1,3})'), season: 3, episode: 4 },
    { re: tokenGroups('(\\d{1,2})\\s*сезон'), season: 3, episode: 0 }
  ]

  for (var s = 0; s < seriesPatterns.length; s++) {
    var rule = seriesPatterns[s]
    var found = box.text.match(rule.re)

    if (!found) continue

    result.season = parseInt(found[rule.season], 10) || 0
    result.episode = rule.episode ? (parseInt(found[rule.episode], 10) || 0) : 0
    result.is_series = true

    box.text = trimSeparators(box.text.replace(found[0], ' '))
    break
  }

  if (!result.is_series) {
    var episodeOnly = box.text.match(tokenGroups('(\\d{1,3})\\s*(?:сери[яи]|сер\\.?|эпизод|episode|ep\\.?)'))

    if (episodeOnly) {
      result.episode = parseInt(episodeOnly[3], 10) || 0
      result.is_series = true
      box.text = trimSeparators(box.text.replace(episodeOnly[0], ' '))
    }
  }

  /* 2. Pipe metadata: "Title | 2020 | Comedy" -------------------------- */

  if (box.text.indexOf('|') > -1) {
    var parts = box.text.split('|')
    var kept = []

    for (var p = 0; p < parts.length; p++) {
      var part = trimSeparators(parts[p])

      if (!part) continue

      if (/^\d{4}$/.test(part) && isYear(part) && !result.year) {
        result.year = part
        continue
      }

      if (GENRES.indexOf(part.toLowerCase()) > -1) {
        result.genres.push(part)
        continue
      }

      kept.push(part)
    }

    box.text = kept.join(' | ')
  }

  /* 3. Bracketed year: "Название (2020)" / "Название [2020]" ----------- */

  var bracketYear = box.text.match(/[\(\[]\s*((?:1[89]|20|21)\d{2})\s*[\)\]]/)

  if (bracketYear) {
    if (!result.year) result.year = bracketYear[1]
    box.text = trimSeparators(box.text.replace(bracketYear[0], ' '))
  }

  /* 4. Slash split: "Название / Original Title" ------------------------ */

  var slash = box.text.match(/\s+\/\s+/)

  if (slash) {
    var index = box.text.indexOf(slash[0])
    var left = trimSeparators(box.text.slice(0, index))
    var right = trimSeparators(box.text.slice(index + slash[0].length))

    if (usable(left) && usable(right)) {
      result.title = left
      result.original_title = right
      box.text = left
    }
  }

  /* 5. Hints, title part only ------------------------------------------ */

  // A title may carry several quality words ("FULL HD 1080p"). All are
  // removed; the most precise one (an explicit height) is kept as the hint.
  var qualityHints = takeHints(box, token(QUALITY_WORD))

  result.quality_hint = bestQualityHint(qualityHints)
  result.voice_hint = takeHint(box, token(VOICE_WORD))
  result.language_hint = takeHint(box, token(LANGUAGE_WORD))

  /* 6. Date-style leftover: "2013-05-04" ------------------------------- */

  var dateMatch = box.text.match(/(^|[\s(])((?:1[89]|20|21)\d{2})-(\d{2})-(\d{2})([\s)]|$)/)

  if (dateMatch) {
    if (!result.year && isYear(dateMatch[2])) result.year = dateMatch[2]
    box.text = trimSeparators(box.text.replace(dateMatch[0], ' '))
  }

  /* 7. Standalone year token (only when no year was found yet) --------- */

  if (!result.year) {
    var yearToken = box.text.match(/(^|[\s|,;\/])((?:1[89]|20|21)\d{2})(?=$|[\s)\],;\/])/)

    if (yearToken) {
      var before = trimSeparators(box.text.slice(0, box.text.indexOf(yearToken[0])))
      var after = trimSeparators(box.text.slice(box.text.indexOf(yearToken[0]) + yearToken[0].length))
      var remainder = trimSeparators([before, after].join(' '))

      if (usable(remainder)) {
        result.year = yearToken[2]
        box.text = remainder
      }
      // Otherwise the number was the title itself ("1917", "2012").
    }
  }

  /* 8. Final title ------------------------------------------------------ */

  if (!result.title) result.title = trimSeparators(box.text)
  else result.title = trimSeparators(result.title)

  /* 9. Remaining date with a month name --------------------------------- */

  var months = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря'
  var monthDate = new RegExp('(^|[\\s(])\\d{1,2}\\s+(?:' + months + ')\\s+((?:1[89]|20|21)\\d{2})([\\s)]|$)', 'i')
  var monthMatch = result.title.match(monthDate)

  if (monthMatch) {
    if (!result.year && isYear(monthMatch[2])) result.year = monthMatch[2]
    result.title = trimSeparators(result.title.replace(monthMatch[0], ' '))
  }

  /* 10. Fallbacks ------------------------------------------------------- */

  if (!result.title && result.original_title) {
    result.title = result.original_title
    result.original_title = ''
  }

  result.title = trimSeparators(result.title)
  result.title_norm = util.normalizeTitle(result.title)
  result.original_title = trimSeparators(result.original_title)

  if (result.season || result.episode) result.is_series = true

  return result
}

function toQuery(raw) {
  var parsed = parse(raw)

  return {
    title: parsed.title,
    original_title: parsed.original_title,
    year: parsed.year,
    season: parsed.season,
    episode: parsed.episode
  }
}

module.exports = {
  parse: parse,
  toQuery: toQuery,
  isYear: isYear
}

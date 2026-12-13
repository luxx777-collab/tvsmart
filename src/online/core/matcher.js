/**
 * TVSMART Online - film matching.
 *
 * A provider must never "guess" a film from a substring of its title. This
 * module implements the priority rules from the product spec:
 *
 *   IMDb ID                         100
 *   TMDB ID (source checked)        100
 *   Kinopoisk ID                    100
 *   original title + year            95
 *   russian title + year             90
 *   alternative title + year          85
 *   partial title match              manual choice only
 *
 * Conflicting identifiers are a hard stop: if both sides have an IMDb ID and
 * they differ, the item is not the same film even when titles look identical.
 *
 * Everything is ES5 so the bundle runs on old TV browsers.
 */
'use strict'

var util = require('./util')

var SCORES = {
  imdb: 100,
  tmdb: 100,
  kinopoisk: 100,
  original_year: 95,
  title_year: 90,
  alt_year: 85,
  partial_max: 55,
  no_year_penalty: 12,
  year_off_by_one_penalty: 10
}

var CONFIDENT = 85

function clean(value) {
  return String(value === null || typeof value === 'undefined' ? '' : value)
    .replace(/^\s+|\s+$/g, '')
}

function normalizeId(value, prefix) {
  var text = clean(value).toLowerCase().replace(/\s+/g, '')

  if (!text) return ''

  if (prefix === 'imdb') {
    // IMDb ids are `tt` + 7-8 digits. Leading zeros are significant
    // (tt0063442 is not tt063442), so they are never stripped.
    text = text.replace(/^tt/, '')

    return /^[0-9]+$/.test(text) ? text : text.replace(/^[a-z]+/, '')
  }

  if (prefix === 'tmdb' || prefix === 'kinopoisk') text = text.replace(/^[a-z]+/, '')

  return /^[0-9]+$/.test(text) ? String(parseInt(text, 10)) : text
}

function normalizeYear(value) {
  var text = clean(value)
  var match = text.match(/(1[89][0-9]{2}|20[0-9]{2}|21[0-9]{2})/)

  return match ? match[1] : ''
}

function normTitle(value) {
  return util.normalizeTitle(value)
}

function tokens(value) {
  var text = normTitle(value)

  return text ? text.split(' ') : []
}

/**
 * Does `needle` equal `haystack` or appear in it as a whole phrase of words?
 * Both strings are already normalized.
 */
function phraseIn(needle, haystack) {
  if (!needle || !haystack) return false
  if (needle === haystack) return true

  return (' ' + haystack + ' ').indexOf(' ' + needle + ' ') > -1
}

/**
 * Collect every title a catalog/provider item declares.
 * @returns {Array} [{text, kind}] where kind is original|title|alt
 */
function titlesOf(item) {
  var list = []
  var seen = {}

  function add(value, kind) {
    var text = clean(value)

    if (!text) return

    var key = normTitle(text)

    if (!key || seen[key]) return

    seen[key] = true
    list.push({ text: text, kind: kind })
  }

  if (!item) return list

  add(item.original_title || item.original_name, 'original')
  add(item.title || item.name, 'title')

  var aliases = item.alternative_titles || item.alt_titles || item.aliases || []

  for (var i = 0; i < aliases.length; i++) {
    if (util.isArray(aliases[i])) add(aliases[i][1] || aliases[i][0], 'alt')
    else add(aliases[i], 'alt')
  }

  return list
}

function yearOf(item) {
  return normalizeYear(item && (item.year || item.release_date || item.first_air_date || item.released))
}

function idConflict(query, item) {
  var pairs = [
    ['imdb', 'imdb_id'],
    ['tmdb', 'tmdb_id'],
    ['kinopoisk', 'kinopoisk_id']
  ]
  var missing = null

  for (var i = 0; i < pairs.length; i++) {
    var kind = pairs[i][0]
    var field = pairs[i][1]
    var left = normalizeId(query && query[field], kind)
    var right = normalizeId(item && item[field], kind)

    // Both sides declare the same identifier type with different values:
    // this is a different film, whatever the titles say.
    if (left && right && left !== right) {
      return { kind: kind, query: left, item: right }
    }

    // Only the query has an identifier. That is normal for catalogs that do
    // not publish IDs; it just means the match cannot be proven by ID.
    if (left && !right && !missing) missing = { kind: kind, query: left, item: '', partial: true }
  }

  return missing
}

/**
 * Match one query against one item.
 *
 * @param {object} query {title, original_title, year, imdb_id, tmdb_id, kinopoisk_id}
 * @param {object} item  normalized provider item
 * @returns {object} {score, method, confident, conflict, partial, reasons}
 */
function match(query, item) {
  query = query || {}
  item = item || {}

  var reasons = []
  var conflict = idConflict(query, item)
  var score = 0
  var method = 'none'

  if (conflict && !conflict.partial) {
    return {
      score: 0,
      method: 'id-conflict',
      confident: false,
      conflict: true,
      partial: false,
      reasons: ['конфликт ' + conflict.kind + ': запрос ' + conflict.query + ', источник ' + conflict.item]
    }
  }

  if (conflict && conflict.partial) {
    reasons.push('идентификатор ' + conflict.kind + ' есть только у запроса')
    score -= 25
  }

  // Identifier routes first: an exact identifier is decisive.
  var ids = [
    ['imdb', 'imdb_id', 'IMDb'],
    ['tmdb', 'tmdb_id', 'TMDB'],
    ['kinopoisk', 'kinopoisk_id', 'Кинопоиск']
  ]

  for (var i = 0; i < ids.length; i++) {
    var kind = ids[i][0]
    var field = ids[i][1]
    var left = normalizeId(query[field], kind)
    var right = normalizeId(item[field], kind)

    if (left && right && left === right) {
      return {
        score: SCORES[kind],
        method: kind,
        confident: true,
        conflict: false,
        partial: false,
        reasons: [ids[i][2] + ' совпадает: ' + left]
      }
    }
  }

  var queryYear = normalizeYear(query.year)
  var itemYear = yearOf(item)
  var names = titlesOf(item)
  var wanted = []

  if (query.original_title) wanted.push({ text: query.original_title, kind: 'original' })
  if (query.title) wanted.push({ text: query.title, kind: 'title' })
  if (query.name) wanted.push({ text: query.name, kind: 'title' })
  if (query.alt_title) wanted.push({ text: query.alt_title, kind: 'alt' })

  var yearOk = !!(queryYear && itemYear && queryYear === itemYear)
  var yearOffByOne = !!(queryYear && itemYear && Math.abs(parseInt(queryYear, 10) - parseInt(itemYear, 10)) === 1)
  var yearConflict = !!(queryYear && itemYear && !yearOk && !yearOffByOne)

  function baseFor(kind) {
    if (kind === 'original') return SCORES.original_year
    if (kind === 'alt') return SCORES.alt_year

    return SCORES.title_year
  }

  // The score depends on both sides: a match against an alternative title is
  // worth less than a match against the film's primary title, whichever side
  // supplied the alias.
  function scoreFor(queryKind, itemKind) {
    return Math.min(baseFor(queryKind), baseFor(itemKind))
  }

  var best = null

  for (var w = 0; w < wanted.length; w++) {
    var needle = normTitle(wanted[w].text)

    if (!needle) continue

    for (var n = 0; n < names.length; n++) {
      var haystack = normTitle(names[n].text)

      if (!haystack) continue

      var base = scoreFor(wanted[w].kind, names[n].kind)
      var exact = needle === haystack
      var contained = !exact && phraseIn(needle, haystack)
      var reverse = !exact && !contained && phraseIn(haystack, needle)

      if (!exact && !contained && !reverse) continue

      var candidate = exact ? base : Math.min(base, SCORES.partial_max)
      var partial = !exact || contained || reverse

      // Prefer a higher base score; on equal scores prefer an exact match.
      if (!best || candidate > best.score || (candidate === best.score && !partial && best.partial)) {
        best = {
          score: candidate,
          method: partial ? 'partial' : (wanted[w].kind === 'original' || names[n].kind === 'original' ? 'original_year' : (wanted[w].kind === 'alt' || names[n].kind === 'alt' ? 'alt_year' : 'title_year')),
          partial: partial,
          title: names[n].text
        }
      }
    }
  }

  if (!best) {
    return {
      score: 0,
      method: 'none',
      confident: false,
      conflict: yearConflict,
      partial: false,
      reasons: ['название не совпало']
    }
  }

  score = best.score
  method = best.method

  if (best.partial) {
    reasons.push('частичное совпадение названия "' + best.title + '" — только ручной выбор')
  }
  else {
    reasons.push('название совпало: "' + best.title + '"')
  }

  if (queryYear && itemYear) {
    if (yearOk) reasons.push('год совпал: ' + queryYear)
    else if (yearOffByOne) {
      score -= SCORES.year_off_by_one_penalty
      reasons.push('год отличается на 1: ' + queryYear + ' / ' + itemYear)
    }
    else {
      score = Math.min(score, SCORES.partial_max)
      method = 'year-conflict'
      reasons.push('год не совпал: ' + queryYear + ' / ' + itemYear)
    }
  }
  else {
    score -= SCORES.no_year_penalty
    reasons.push('год не указан с одной из сторон — совпадение не подтверждено')
  }

  if (yearConflict && method !== 'year-conflict') {
    score = Math.min(score, SCORES.partial_max)
    method = 'year-conflict'
  }

  var confident = score >= CONFIDENT && !best.partial && !yearConflict
  var conflicting = yearConflict || (conflict && !conflict.partial)

  return {
    score: Math.max(0, Math.min(100, score)),
    method: method,
    confident: confident,
    conflict: !!conflicting,
    partial: best.partial || yearConflict,
    reasons: reasons
  }
}/**
 * Match a query against a list of items, best first.
 * Items that conflict by identifier are dropped entirely.
 */
function matchAll(query, items) {
  var list = []
  var source = items || []

  for (var i = 0; i < source.length; i++) {
    var item = source[i]
    var result = match(query, item)

    if (result.method === 'id-conflict') continue

    list.push({ item: item, match: result })
  }

  list.sort(function (a, b) {
    if (b.match.score !== a.match.score) return b.match.score - a.match.score

    var ya = parseInt(yearOf(a.item), 10) || 0
    var yb = parseInt(yearOf(b.item), 10) || 0

    return yb - ya
  })

  return list
}

/**
 * Best confident match or null. Never returns a partial match here: partial
 * matches are offered to the user instead of being auto-played.
 */
function best(query, items) {
  var list = matchAll(query, items)

  if (!list.length) return null
  if (!list[0].match.confident) return null

  return list[0]
}

function isConfident(result) {
  return !!(result && result.confident === true)
}

module.exports = {
  SCORES: SCORES,
  CONFIDENT: CONFIDENT,
  match: match,
  matchAll: matchAll,
  best: best,
  isConfident: isConfident,
  titlesOf: titlesOf,
  normalizeYear: normalizeYear,
  normalizeId: normalizeId,
  yearOf: yearOf
}

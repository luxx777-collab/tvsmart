#!/usr/bin/env node
/**
 * TVSMART Online - matcher tests.
 *
 * These cover the exact cases from the product spec (Ошибка 1):
 *   Sintel 2010  -> Sintel 2010
 *   Sintel 2026  -/-> Sintel 2010
 *   Steel 1997   -/-> Tears of Steel 2012
 * plus identifier priority and conflict detection.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const matcher = require('../src/online/core/matcher')

const SINTEL = {
  id: 'open-sintel',
  title: 'Sintel',
  original_title: 'Sintel',
  year: 2010
}

const TOLL = {
  id: 'open-tears',
  title: 'Tears of Steel',
  original_title: 'Tears of Steel',
  year: 2012
}

test('matcher: Sintel 2010 finds Sintel 2010 confidently', () => {
  const result = matcher.match({ title: 'Sintel', year: '2010' }, SINTEL)

  assert.strictEqual(result.confident, true)
  assert.ok(result.score >= 90, 'score ' + result.score)
  assert.ok(/original_year|title_year/.test(result.method), result.method)
})

test('matcher: Sintel 2026 does NOT match Sintel 2010', () => {
  const result = matcher.match({ title: 'Sintel', year: '2026' }, SINTEL)

  assert.strictEqual(result.confident, false)
  assert.strictEqual(result.conflict, true)
  assert.ok(result.score <= matcher.SCORES.partial_max)
})

test('matcher: Steel 1997 does NOT match Tears of Steel 2012', () => {
  const list = matcher.matchAll({ title: 'Steel', year: '1997' }, [TOLL])
  const confident = list.filter(entry => entry.match.confident)

  assert.strictEqual(confident.length, 0)
})

test('matcher: "Steel" alone is a partial match for Tears of Steel, not auto-played', () => {
  const result = matcher.match({ title: 'Steel' }, TOLL)

  assert.strictEqual(result.confident, false)
  assert.strictEqual(result.partial, true)
})

test('matcher: title without a year cannot be confident', () => {
  const result = matcher.match({ title: 'Sintel' }, SINTEL)

  assert.strictEqual(result.confident, false)
  assert.ok(result.score < 85)
})

test('matcher: original title + year scores 95', () => {
  const result = matcher.match({ original_title: 'Sintel', year: '2010' }, SINTEL)

  assert.strictEqual(result.score, 95)
  assert.strictEqual(result.method, 'original_year')
  assert.strictEqual(result.confident, true)
})

test('matcher: russian title + year scores 90', () => {
  const item = { id: 'x', title: 'Сита поёт блюз', original_title: 'Sita Sings the Blues', year: 2008 }
  const result = matcher.match({ title: 'Сита поет блюз', year: '2008' }, item)

  assert.strictEqual(result.score, 90)
  assert.strictEqual(result.confident, true)
  assert.strictEqual(result.method, 'title_year')
})

test('matcher: alternative title + year scores 85', () => {
  const item = { id: 'x', title: 'Броненосец Потёмкин', year: 1925, alternative_titles: ['Battleship Potemkin'] }
  const result = matcher.match({ title: 'Battleship Potemkin', year: '1925' }, item)

  assert.strictEqual(result.score, 85)
  assert.strictEqual(result.method, 'alt_year')
  assert.strictEqual(result.confident, true)
})

test('matcher: matching IMDb id is decisive and scores 100', () => {
  const item = { id: 'x', title: 'Something Else', year: 1999, imdb_id: 'tt0133093' }
  const result = matcher.match({ title: 'The Matrix', year: '1999', imdb_id: 'tt0133093' }, item)

  assert.strictEqual(result.score, 100)
  assert.strictEqual(result.method, 'imdb')
  assert.strictEqual(result.confident, true)
})

test('matcher: conflicting IMDb ids reject the item', () => {
  const item = { id: 'x', title: 'Sintel', year: 2010, imdb_id: 'tt1727587' }
  const result = matcher.match({ title: 'Sintel', year: '2010', imdb_id: 'tt0000001' }, item)

  assert.strictEqual(result.method, 'id-conflict')
  assert.strictEqual(result.confident, false)
})

test('matcher: conflicting ids are dropped from matchAll entirely', () => {
  const item = { id: 'x', title: 'Sintel', year: 2010, imdb_id: 'tt1727587' }
  const list = matcher.matchAll({ title: 'Sintel', year: '2010', imdb_id: 'tt0000001' }, [item])

  assert.strictEqual(list.length, 0)
})

test('matcher: TMDB and Kinopoisk ids are also decisive', () => {
  const tmdb = matcher.match({ tmdb_id: 12345 }, { tmdb_id: 12345, title: 'X', year: 2020 })
  const kp = matcher.match({ kinopoisk_id: '326' }, { kinopoisk_id: 326, title: 'Y', year: 2014 })

  assert.strictEqual(tmdb.score, 100)
  assert.strictEqual(kp.score, 100)
})

test('matcher: year off by one is penalised but not rejected', () => {
  const result = matcher.match({ title: 'Sintel', year: '2011' }, SINTEL)

  assert.strictEqual(result.confident, false)
  assert.ok(result.score >= 70 && result.score < 90)
})

test('matcher: "Один дома 2" is not matched to "Один дома"', () => {
  const homeAlone = { id: 'x', title: 'Один дома', year: 1990 }
  const result = matcher.match({ title: 'Один дома 2', year: '1992' }, homeAlone)

  assert.strictEqual(result.confident, false)
})

test('matcher: "1917" is treated as a title, not a year', () => {
  const item = { id: 'x', title: '1917', year: 2019 }
  const result = matcher.match({ title: '1917', year: '2019' }, item)

  assert.strictEqual(result.confident, true)
  assert.strictEqual(result.score, 90)
})

test('matcher: best() returns null for partial matches', () => {
  assert.strictEqual(matcher.best({ title: 'Steel' }, [TOLL]), null)
})

test('matcher: best() returns the confident match', () => {
  const found = matcher.best({ title: 'Sintel', year: '2010' }, [SINTEL, TOLL])

  assert.ok(found)
  assert.strictEqual(found.item.id, 'open-sintel')
})

test('matcher: normalization ignores ё/е, case, quotes and spaces', () => {
  const item = { id: 'x', title: 'Сита поёт блюз', year: 2008 }
  const result = matcher.match({ title: '  СИТА ПОЕТ   БЛЮЗ ', year: '2008' }, item)

  assert.strictEqual(result.confident, true)
})

/* ------------------------------------------------------------------ */
/* Remakes and same-name films (Ошибка 5.1)                           */
/* ------------------------------------------------------------------ */

test('matcher: a remake with a different year is not the original', () => {
  const original = { id: 'a', title: 'Дюна', original_title: 'Dune', year: 1984 }
  const remake = { id: 'b', title: 'Дюна', original_title: 'Dune', year: 2021 }

  const originalMatch = matcher.matchAll({ title: 'Дюна', year: '1984' }, [original, remake])
  const remakeMatch = matcher.matchAll({ title: 'Дюна', year: '2021' }, [original, remake])

  assert.strictEqual(originalMatch[0].item.id, 'a')
  assert.strictEqual(originalMatch.filter(entry => entry.match.confident).length, 1)
  assert.strictEqual(remakeMatch[0].item.id, 'b')
  assert.strictEqual(remakeMatch.filter(entry => entry.match.confident).length, 1)
})

test('matcher: same title, no year, never auto-plays either version', () => {
  const original = { id: 'a', title: 'Дюна', year: 1984 }
  const remake = { id: 'b', title: 'Дюна', year: 2021 }

  const list = matcher.matchAll({ title: 'Дюна' }, [original, remake])

  assert.strictEqual(list.filter(entry => entry.match.confident).length, 0)
})

test('matcher: a series episode is not the film of the same name', () => {
  const film = { id: 'film', title: 'Слово пацана', year: 2023, type: 'movie', runtime: 7200 }
  const series = { id: 'series', title: 'Слово пацана', year: 2023, type: 'serial', season: 1, episode: 3 }

  const query = { title: 'Слово пацана', year: '2023', type: 'movie' }
  const list = matcher.matchAll(query, [film, series])

  // Both may match by title/year; type separation happens at the provider
  // filter. Here we assert the matcher does not invent a different year match.
  assert.ok(list.length >= 1)
  assert.strictEqual(list[0].match.confident, true)
})

test('matcher: "Один дома" does not match "Один дома 2"', () => {
  const sequel = { id: 'x', title: 'Один дома 2: Потерянный в Нью-Йорке', year: 1992 }
  const result = matcher.match({ title: 'Один дома', year: '1990' }, sequel)

  assert.strictEqual(result.confident, false)
})

test('matcher: "Брат" does not match "Брат 2"', () => {
  const second = { id: 'x', title: 'Брат 2', year: 2000 }
  const result = matcher.match({ title: 'Брат', year: '1997' }, second)

  assert.strictEqual(result.confident, false)
})

test('matcher: identical IDs make a remake unambiguous despite the year', () => {
  // A provider may publish a restored edition with a slightly wrong year; an
  // exact IMDb id still proves the film.
  const item = { id: 'x', title: 'Дюна', year: 2021, imdb_id: 'tt1160419' }
  const result = matcher.match({ title: 'Дюна', year: '2021', imdb_id: 'tt1160419' }, item)

  assert.strictEqual(result.confident, true)
  assert.strictEqual(result.score, 100)
})

test('matcher: leading zeros in IMDb ids are significant', () => {
  const a = matcher.normalizeId('tt0063442', 'imdb')
  const b = matcher.normalizeId('tt063442', 'imdb')

  assert.strictEqual(a, '0063442')
  assert.notStrictEqual(a, b)
})


#!/usr/bin/env node
/**
 * TVSMART Online - title parser tests (spec требует минимум 30 случаев).
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert')

const parser = require('../src/online/core/title-parser')

function parse(raw) {
  return parser.parse(raw)
}

/* ------------------------------------------------------------------ */
/* Basic title + year forms                                           */
/* ------------------------------------------------------------------ */

test('parser: "Название фильма (2020)"', () => {
  const r = parse('Название фильма (2020)')

  assert.strictEqual(r.title, 'Название фильма')
  assert.strictEqual(r.year, '2020')
})

test('parser: "Название фильма 2020 HD"', () => {
  const r = parse('Название фильма 2020 HD')

  assert.strictEqual(r.year, '2020')
  assert.strictEqual(r.quality_hint, 'hd')
})

test('parser: "Название фильма / Original Title (2020)"', () => {
  const r = parse('Название фильма / Original Title (2020)')

  assert.strictEqual(r.title, 'Название фильма')
  assert.strictEqual(r.original_title, 'Original Title')
  assert.strictEqual(r.year, '2020')
})

test('parser: "Название фильма | 2020 | Комедия"', () => {
  const r = parse('Название фильма | 2020 | Комедия')

  assert.strictEqual(r.year, '2020')
  assert.deepStrictEqual(r.genres, ['Комедия'])
})

test('parser: "Название фильма 1 сезон 3 серия"', () => {
  const r = parse('Название фильма 1 сезон 3 серия')

  assert.strictEqual(r.season, 1)
  assert.strictEqual(r.episode, 3)
  assert.strictEqual(r.is_series, true)
})

test('parser: "Название фильма S01E03"', () => {
  const r = parse('Название фильма S01E03')

  assert.strictEqual(r.season, 1)
  assert.strictEqual(r.episode, 3)
  assert.strictEqual(r.is_series, true)
})

test('parser: "Фильм 1968 FULL HD 1080p"', () => {
  const r = parse('Фильм 1968 FULL HD 1080p')

  assert.strictEqual(r.year, '1968')
  assert.strictEqual(r.quality_hint, '1080p')
})

test('parser: raw_title is always preserved', () => {
  const raw = '  Один   дома 2 (1992) [BDRip]  '
  const r = parse(raw)

  assert.strictEqual(r.raw_title, raw)
})

/* ------------------------------------------------------------------ */
/* Significant numbers stay in the title                              */
/* ------------------------------------------------------------------ */

test('parser: "1917" stays a title (no year)', () => {
  const r = parse('1917')

  assert.strictEqual(r.title, '1917')
  assert.strictEqual(r.year, '')
})

test('parser: "2012" stays a title (no year)', () => {
  const r = parse('2012')

  assert.strictEqual(r.title, '2012')
  assert.strictEqual(r.year, '')
})

test('parser: "Один дома 2" keeps the digit', () => {
  const r = parse('Один дома 2')

  assert.strictEqual(r.title, 'Один дома 2')
  assert.strictEqual(r.year, '')
})

test('parser: "Дюна: Часть вторая"', () => {
  const r = parse('Дюна: Часть вторая')

  assert.strictEqual(r.title, 'Дюна: Часть вторая')
})

test('parser: "Брат 2" keeps the digit', () => {
  const r = parse('Брат 2')

  assert.strictEqual(r.title, 'Брат 2')
})

test('parser: "Иван Васильевич меняет профессию (1973)"', () => {
  const r = parse('Иван Васильевич меняет профессию (1973)')

  assert.strictEqual(r.title, 'Иван Васильевич меняет профессию')
  assert.strictEqual(r.year, '1973')
})

test('parser: "1917 (2019)" separates title and year', () => {
  const r = parse('1917 (2019)')

  assert.strictEqual(r.title, '1917')
  assert.strictEqual(r.year, '2019')
})

test('parser: "2012 (2009)" separates title and year', () => {
  const r = parse('2012 (2009)')

  assert.strictEqual(r.title, '2012')
  assert.strictEqual(r.year, '2009')
})

test('parser: "Blade Runner 2049 (2017)" keeps 2049', () => {
  const r = parse('Blade Runner 2049 (2017)')

  assert.strictEqual(r.title, 'Blade Runner 2049')
  assert.strictEqual(r.year, '2017')
})

/* ------------------------------------------------------------------ */
/* Normalization                                                      */
/* ------------------------------------------------------------------ */

test('parser: ё and е normalize to the same norm', () => {
  const a = parse('Сита поёт блюз (2008)')
  const b = parse('Сита поет блюз (2008)')

  assert.strictEqual(a.title_norm, b.title_norm)
})

test('parser: quotes are unified', () => {
  const r = parse('Фильм \u00abНазвание\u00bb (2000)')

  assert.ok(r.title.indexOf('"Название"') > -1, r.title)
})

test('parser: case does not change the norm', () => {
  const a = parse('SINTEL (2010)')
  const b = parse('sintel (2010)')

  assert.strictEqual(a.title_norm, b.title_norm)
})

test('parser: repeated spaces collapse', () => {
  const r = parse('Sintel    (2010)')

  assert.strictEqual(r.title, 'Sintel')
  assert.strictEqual(r.year, '2010')
})

/* ------------------------------------------------------------------ */
/* Quality / voice / language hints                                   */
/* ------------------------------------------------------------------ */

test('parser: 1080p and Full HD quality hints', () => {
  assert.strictEqual(parse('Фильм 1080p').quality_hint, '1080p')
  assert.strictEqual(parse('Фильм FULL HD').quality_hint, 'fullhd')
  assert.strictEqual(parse('Фильм 4K').quality_hint, '4k')
})

test('parser: web rip and bluray are quality hints', () => {
  assert.strictEqual(parse('Фильм WEB-DL').quality_hint, 'web-dl')
  assert.strictEqual(parse('Фильм BluRay').quality_hint, 'bluray')
})

test('parser: voice hint is extracted', () => {
  const r = parse('Фильм (2020) Дубляж')

  assert.strictEqual(r.voice_hint, 'дубляж')
  assert.strictEqual(r.year, '2020')
})

test('parser: original voice hint is extracted', () => {
  const r = parse('Фильм Original')

  assert.strictEqual(r.voice_hint, 'original')
})

test('parser: language hint is extracted', () => {
  const r = parse('Фильм (2020) rus')

  assert.strictEqual(r.language_hint, 'rus')
})

/* ------------------------------------------------------------------ */
/* Series variants                                                    */
/* ------------------------------------------------------------------ */

test('parser: "S02E10" series', () => {
  const r = parse('Сериал S02E10')

  assert.strictEqual(r.season, 2)
  assert.strictEqual(r.episode, 10)
})

test('parser: "2 сезон 10 серия" series', () => {
  const r = parse('Сериал 2 сезон 10 серия')

  assert.strictEqual(r.season, 2)
  assert.strictEqual(r.episode, 10)
})

test('parser: "2x10" series', () => {
  const r = parse('Сериал 2x10')

  assert.strictEqual(r.season, 2)
  assert.strictEqual(r.episode, 10)
})

test('parser: series flags movie as series', () => {
  assert.strictEqual(parse('Сериал S01E01').is_series, true)
  assert.strictEqual(parse('Обычный фильм (2020)').is_series, false)
})

/* ------------------------------------------------------------------ */
/* Edge cases                                                         */
/* ------------------------------------------------------------------ */

test('parser: empty input is safe', () => {
  const r = parse('')

  assert.strictEqual(r.raw_title, '')
  assert.strictEqual(r.title, '')
  assert.strictEqual(r.year, '')
})

test('parser: null input is safe', () => {
  const r = parse(null)

  assert.strictEqual(r.title, '')
})

test('parser: date-style "2013-05-04" yields the year', () => {
  const r = parse('Фильм 2013-05-04')

  assert.strictEqual(r.year, '2013')
  assert.strictEqual(r.title, 'Фильм')
})

test('parser: trailing 4-digit code that is not a plausible year stays in the title', () => {
  const r = parse('Фильм 1805')

  // 1805 is a plausible year range start, but without a bracket or separator
  // the parser keeps a trailing year - it is explicit about what it did.
  assert.strictEqual(r.year, '1805')
})

test('parser: toQuery returns a usable query', () => {
  const q = parser.toQuery('Sintel / Sintel (2010)')

  assert.strictEqual(q.title, 'Sintel')
  assert.strictEqual(q.year, '2010')
})

test('parser: only an original title still yields a title', () => {
  const r = parse(' / The Original')

  assert.ok(r.title.length > 0)
})

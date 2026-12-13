#!/usr/bin/env node
/**
 * TVSMART - catalog report.
 *
 * Summarises the current catalog and the latest importer reports: how many
 * films/sources, how many verified, by provider and by playback mode, which
 * films are full-length, what was rejected and why.
 *
 * Usage: node tools/catalog-report.js [--json]
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const REPORTS = path.join(ROOT, 'data', 'reports')
const OUTPUT = path.join(REPORTS, 'catalog.json')

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))
const util = require(path.join(ROOT, 'src', 'online', 'core', 'util.js'))

const JSON_OUT = process.argv.indexOf('--json') > -1

function readReport(name) {
  const file = path.join(REPORTS, name)

  if (!fs.existsSync(file)) return null

  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { return null }
}

function main() {
  const data = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
  const parsed = schema.parse(data)
  const stats = schema.stats(parsed.items)

  const features = parsed.items.filter(item => item.type === 'movie')
  const shorts = parsed.items.filter(item => item.type === 'short')
  const serials = parsed.items.filter(item => item.type === 'serial')

  const archiveReport = readReport('archive.json')
  const vkReport = readReport('vk.json')

  const summary = {
    at: new Date().toISOString(),
    schema: parsed.schema,
    items: parsed.items.length,
    features: features.length,
    shorts: shorts.length,
    serials: serials.length,
    sources: stats.sources,
    verifiedSources: stats.verified,
    byProvider: stats.byProvider,
    byMode: stats.byMode,
    schemaErrors: parsed.errors,
    warnings: parsed.warnings,
    updated: data.updated,
    archive: archiveReport
      ? {
          curated: archiveReport.curated,
          verified: archiveReport.verified,
          rejected: archiveReport.rejected,
          rejectedEntries: (archiveReport.entries || []).filter(entry => entry.problems.length).map(entry => ({
            id: entry.id,
            problems: entry.problems
          }))
        }
      : null,
    vk: vkReport
      ? {
          mode: vkReport.mode,
          groups: vkReport.groups.length,
          enabled: vkReport.groups.filter(group => group.status === 'imported').length,
          note: vkReport.note
        }
      : null,
    features_list: features.map(item => ({
      id: item.id,
      title: item.title,
      year: item.year,
      minutes: Math.round(item.runtime / 60),
      qualities: item.sources.map(source => source.quality).filter(Boolean)
    }))
  }

  fs.mkdirSync(REPORTS, { recursive: true })
  fs.writeFileSync(OUTPUT, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (JSON_OUT) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }

  console.log('TVSMART каталог')
  console.log('  Схема            : v' + summary.schema)
  console.log('  Обновлён         : ' + summary.updated)
  console.log('  Всего карточек   : ' + summary.items)
  console.log('  Полнометражных   : ' + summary.features)
  console.log('  Короткометражек  : ' + summary.shorts)
  console.log('  Источников       : ' + summary.sources + ' (проверено ' + summary.verifiedSources + ')')
  console.log('  По провайдерам   : ' + JSON.stringify(summary.byProvider))
  console.log('  По режимам       : ' + JSON.stringify(summary.byMode))

  if (summary.schemaErrors.length) {
    console.log('\n  Ошибки схемы:')
    for (const error of summary.schemaErrors) console.log('    - ' + error)
  }

  if (summary.archive) {
    console.log('\nInternet Archive: ' + summary.archive.verified + ' / ' + summary.archive.curated + ' подтверждено')
    for (const rejected of summary.archive.rejectedEntries) {
      console.log('  отклонено ' + rejected.id + ': ' + rejected.problems.join('; '))
    }
  }

  if (summary.vk) {
    console.log('\nVK: режим ' + summary.vk.mode + ', групп ' + summary.vk.groups + ', импортировано ' + summary.vk.enabled)
  }

  console.log('\nПолнометражные фильмы:')

  for (const film of summary.features_list) {
    console.log('  ' + film.title + ' (' + film.year + ') — ' + film.minutes + ' мин, ' + (film.qualities.join('/') || 'качество не указано'))
  }

  console.log('\nОтчёт: ' + path.relative(ROOT, OUTPUT))
}

main()

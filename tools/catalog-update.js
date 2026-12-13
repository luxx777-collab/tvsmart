#!/usr/bin/env node
/**
 * TVSMART - catalog update.
 *
 * Orchestrates every allowed importer, then validates the merged result before
 * replacing data/catalog.json. The write is atomic and the previous catalog is
 * kept when the new one fails validation or comes back empty.
 *
 * This is what .github/workflows/update-catalog.yml runs once a day.
 *
 * Usage: node tools/catalog-update.js [--dry-run] [--skip-archive]
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const CATALOG = path.join(ROOT, 'data', 'catalog.json')
const BACKUP = path.join(ROOT, 'data', 'catalog.backup.json')
const REPORT = path.join(ROOT, 'data', 'reports', 'update.json')

const schema = require(path.join(ROOT, 'src', 'online', 'core', 'catalog-schema.js'))

const DRY = process.argv.indexOf('--dry-run') > -1
const SKIP_ARCHIVE = process.argv.indexOf('--skip-archive') > -1

function run(script, args) {
  const file = path.join(ROOT, 'tools', script)

  try {
    const output = execFileSync(process.execPath, [file].concat(args || []), {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })

    return { ok: true, output: output }
  } catch (error) {
    return {
      ok: false,
      output: (error.stdout || '') + (error.stderr || ''),
      error: error.message
    }
  }
}

function main() {
  const report = {
    at: new Date().toISOString(),
    steps: [],
    before: 0,
    after: 0,
    published: false
  }

  const before = schema.parse(JSON.parse(fs.readFileSync(CATALOG, 'utf8')))

  report.before = before.items.length

  fs.writeFileSync(BACKUP, JSON.stringify(JSON.parse(fs.readFileSync(CATALOG, 'utf8')), null, 2) + '\n', 'utf8')

  if (!SKIP_ARCHIVE) {
    const archive = run('import-archive.js', DRY ? ['--dry-run'] : [])

    report.steps.push({ step: 'import:archive', ok: archive.ok, output: archive.output.slice(-2000) })

    console.log('import:archive ' + (archive.ok ? 'ok' : 'failed'))

    if (!archive.ok) console.error(archive.output.slice(-1000))
  }

  const vk = run('import-vk.js')

  report.steps.push({ step: 'import:vk', ok: vk.ok, output: vk.output.slice(-2000) })

  console.log('import:vk ' + (vk.ok ? 'ok' : 'failed') + ' (каталог VK включается только вручную)')

  if (DRY) {
    report.after = schema.parse(JSON.parse(fs.readFileSync(CATALOG, 'utf8'))).items.length
    report.published = false

    console.log('\nDry run: каталог не заменён.')
    writeReport(report)

    return
  }

  const after = schema.parse(JSON.parse(fs.readFileSync(CATALOG, 'utf8')))

  report.after = after.items.length

  if (!after.ok || after.items.length === 0) {
    // Restore the last working version instead of publishing an empty catalog.
    fs.copyFileSync(BACKUP, CATALOG)
    report.published = false
    report.rolledBack = true

    console.error('\nНовый каталог не прошёл проверку: восстановлена предыдущая версия.')
    writeReport(report)
    process.exit(1)
  }

  report.published = true

  console.log('\nКаталог обновлён: ' + before.items.length + ' → ' + after.items.length + ' фильмов')

  writeReport(report)
}

function writeReport(report) {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true })
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log('Отчёт: ' + path.relative(ROOT, REPORT))
}

try {
  main()
} catch (error) {
  console.error(error)
  process.exit(1)
}

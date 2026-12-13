#!/usr/bin/env node
/**
 * TVSMART - full catalog pipeline.
 *
 * `npm run catalog:update` is the documented command. The pipeline used to be
 * reachable only as tools/catalog-update.js, which made the command list in
 * the docs and in CI diverge. This wrapper keeps a single implementation and a
 * single command name.
 *
 * Order (see docs/IMPORTERS.md):
 *   1. import:archive   - verified archive.org entries
 *   2. import:vk        - only curated, rights-confirmed entries
 *   3. deduplicate      - film/source identity rules
 *   4. catalog:verify   - schema + HTTPS + signature
 *   5. catalog:report   - human-readable report
 *
 * A failed step never publishes an empty catalog: catalog-update.js restores
 * the backup before exiting non-zero.
 */
'use strict'

const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')

function step(script, args) {
  const file = path.join(ROOT, 'tools', script)

  try {
    execFileSync(process.execPath, [file].concat(args || []), { cwd: ROOT, stdio: 'inherit' })
    return true
  } catch (error) {
    console.error('шаг ' + script + ' завершился с ошибкой')
    return false
  }
}

const dry = process.argv.indexOf('--dry-run') > -1

const ok = step('catalog-update.js', dry ? ['--dry-run'] : [])

if (!ok) process.exit(1)

if (!dry) {
  step('deduplicate.js')
  step('catalog-verify.js')
  step('catalog-report.js')
}

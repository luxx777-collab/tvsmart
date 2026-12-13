#!/usr/bin/env node
/**
 * TVSMART - HTML / JSON-LD importer.
 *
 * A thin, explicit entry point for the page-based importer, so the workflow in
 * docs/IMPORTERS.md matches the command list in the product spec:
 *
 *   npm run import:html
 *
 * It delegates to tools/import-studios.js, which owns the actual extraction of
 * schema.org VideoObject, <video>/<source> and Media RSS. Keeping one
 * implementation matters: two HTML parsers inevitably disagree about which
 * page is allowed to be read.
 *
 * Nothing here writes data/catalog.json. A page can only propose a candidate;
 * publishing it is a human decision after a rights check.
 */
'use strict'

const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const target = path.join(ROOT, 'tools', 'import-studios.js')

try {
  const output = execFileSync(process.execPath, [target].concat(process.argv.slice(2)), {
    cwd: ROOT,
    stdio: 'inherit'
  })

  void output
} catch (error) {
  process.exit(typeof error.status === 'number' ? error.status : 1)
}

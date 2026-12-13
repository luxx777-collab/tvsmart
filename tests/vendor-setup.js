/**
 * Copies the browser test fixtures from node_modules on demand.
 *
 * jquery and hls.js are development dependencies and are not committed:
 * the published plugins do not use them, only the local test pages do.
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const VENDOR = path.join(__dirname, 'vendor')

const FILES = [
  ['jquery', path.join(ROOT, 'node_modules', 'jquery', 'dist', 'jquery.min.js')],
  ['hls', path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js')]
]

function ensure() {
  fs.mkdirSync(VENDOR, { recursive: true })

  for (const [name, source] of FILES) {
    const target = path.join(VENDOR, path.basename(source))

    if (!fs.existsSync(source)) {
      throw new Error('Missing ' + name + ' in node_modules. Run npm install first.')
    }

    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size) {
      fs.copyFileSync(source, target)
    }
  }

  return VENDOR
}

module.exports = { ensure }

#!/usr/bin/env node
/**
 * ES5 syntax and safety checks for the distributable bundles.
 *
 * Lampa runs on old TV browsers, so both plugins are parsed as pure ES5.
 * The check also blocks patterns that could inject unverified HTML or code.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const acorn = require('acorn')

const ROOT = path.resolve(__dirname, '..')

const FILES = [
  { file: 'test.js', guard: 'window.tvsmart_test_ready', prefix: 'tvsmart_test_' },
  { file: 'online.js', guard: 'window.tvsmart_online_ready', prefix: 'tvsmart_online_' },
  { file: 'clips.js', guard: 'window.tvsmart_clips_ready', prefix: 'tvsmart_clips_' }
]

const FORBIDDEN = [
  { re: /\beval\s*\(/, message: 'eval() is forbidden' },
  { re: /new\s+Function\s*\(/, message: 'new Function() is forbidden' },
  { re: /\.innerHTML\s*=/, message: 'innerHTML assignment is forbidden (unverified HTML)' },
  { re: /document\.write\s*\(/, message: 'document.write() is forbidden' }
]

let failed = 0

for (const target of FILES) {
  const file = path.join(ROOT, target.file)
  const code = fs.readFileSync(file, 'utf8')

  try {
    acorn.parse(code, { ecmaVersion: 5, sourceType: 'script', allowHashBang: false })
    console.log(`ok   ${target.file}: ES5 syntax`)
  } catch (error) {
    failed++
    console.error(`FAIL ${target.file}: not ES5 - ${error.message}`)
  }

  for (const rule of FORBIDDEN) {
    if (rule.re.test(code)) {
      failed++
      console.error(`FAIL ${target.file}: ${rule.message}`)
    }
  }

  if (code.indexOf(target.guard) === -1) {
    failed++
    console.error(`FAIL ${target.file}: missing global guard ${target.guard}`)
  }

  if (code.indexOf(target.prefix) === -1) {
    failed++
    console.error(`FAIL ${target.file}: missing storage prefix ${target.prefix}`)
  }

  if (code.indexOf('https://luxx777-collab.github.io/tvsmart/') === -1) {
    failed++
    console.error(`FAIL ${target.file}: missing GitHub Pages install URL in banner`)
  }

  if (code.indexOf('http://') > -1) {
    const lines = code.split('\n').filter(line => line.indexOf('http://') > -1)

    console.log(`info ${target.file}: ${lines.length} line(s) contain http:// (expected only documentation/placeholders)`)
  }

  console.log(`size ${target.file}: ${Buffer.byteLength(code, 'utf8')} bytes`)
}

if (failed) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}

console.log('\nAll ES5/safety checks passed')

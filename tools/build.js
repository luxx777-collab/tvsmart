#!/usr/bin/env node
/**
 * TVSMART build script.
 *
 * Bundles the ES5 sources from src/ into standalone Lampa plugins:
 *   - test.js
 *   - online.js
 *
 * No external dependencies and no transpiler: the sources are written in ES5
 * on purpose, so old TVs (Orsay / Tizen 2.x / old Android WebView) can run the
 * result without any polyfill.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const VERSION_FILE = path.join(ROOT, 'version.json')

const version = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'))

const BUILDS = [
  {
    output: 'test.js',
    entry: 'src/test/main.js',
    title: 'TVSMART Test',
    version: version.test,
    flag: 'tvsmart_test_ready'
  },
  {
    output: 'online.js',
    entry: 'src/online/main.js',
    title: 'TVSMART Online',
    version: version.online,
    flag: 'tvsmart_online_ready'
  },
  {
    output: 'clips.js',
    entry: 'src/clips/main.js',
    title: 'TVSMART Clips',
    version: version.clips || version.version,
    flag: 'tvsmart_clips_ready'
  }
]

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

function normalize(file) {
  return path.relative(ROOT, file).split(path.sep).join('/')
}

function resolveRequest(fromFile, request) {
  if (request.indexOf('data/') === 0) {
    const json = path.join(ROOT, request)
    if (!fs.existsSync(json)) throw new Error('Cannot resolve ' + request + ' from ' + normalize(fromFile))
    return { id: request.replace(/\.json$/, ''), file: json, json: true }
  }

  if (request.charAt(0) !== '.') throw new Error('Only relative and data/ requests are supported: ' + request)

  let file = path.resolve(path.dirname(fromFile), request)

  if (/\.json$/.test(file)) {
    if (!fs.existsSync(file)) throw new Error('Cannot resolve ' + request + ' from ' + normalize(fromFile))
    return { id: normalize(file).replace(/\.json$/, ''), file: file, json: true }
  }

  if (!/\.js$/.test(file)) file += '.js'

  if (!fs.existsSync(file)) throw new Error('Cannot resolve ' + request + ' from ' + normalize(fromFile))

  return { id: normalize(file).replace(/\.js$/, ''), file: file, json: false }
}

function collect(entry) {
  const modules = []
  const seen = {}
  const stack = [entry]

  while (stack.length) {
    const file = stack.shift()
    const id = normalize(file).replace(/\.js$/, '')

    if (seen[id]) continue

    seen[id] = true

    const code = read(file)
    const deps = []
    const re = /require\((['"])([^'"]+)\1\)/g
    let match

    while ((match = re.exec(code))) deps.push(resolveRequest(file, match[2]))

    modules.push({ id: id, file: file, code: code, json: false })

    deps.forEach(function (dep) {
      if (dep.json) {
        if (seen[dep.id]) return
        seen[dep.id] = true
        modules.push({ id: dep.id, json: true, value: JSON.parse(read(dep.file)) })
      }
      else stack.push(dep.file)
    })
  }

  return modules
}

function wrap(modules, entryId) {
  const parts = []

  parts.push('(function () {')
  parts.push('    "use strict";')
  parts.push('')
  parts.push('    var __modules = {};')
  parts.push('    var __cache = {};')
  parts.push('')
  parts.push('    function __define(id, factory) { __modules[id] = factory; }')
  parts.push('')
  parts.push('    function __require(id) {')
  parts.push('        if (__cache[id]) return __cache[id].exports;')
  parts.push('')
  parts.push('        var module = { exports: {} };')
  parts.push('')
  parts.push('        __cache[id] = module;')
  parts.push('        __modules[id](module, module.exports, __require);')
  parts.push('')
  parts.push('        return module.exports;')
  parts.push('    }')
  parts.push('')

  modules.forEach(function (item) {
    if (item.json) {
      parts.push('    __define("' + item.id + '", function (module) {')
      parts.push('        module.exports = ' + JSON.stringify(item.value) + ';')
      parts.push('    });')
      parts.push('')
    }
    else {
      const rewritten = item.code.replace(/require\((['"])([^'"]+)\1\)/g, function (whole, quote, request) {
        return 'require("' + resolveRequest(item.file, request).id + '")'
      })

      parts.push('    __define("' + item.id + '", function (module, exports, require) {')
      parts.push(rewritten.replace(/\s+$/, ''))
      parts.push('    });')
      parts.push('')
    }
  })

  parts.push('    __require("' + entryId + '");')
  parts.push('')
  parts.push('})();')
  parts.push('')

  return parts.join('\n')
}

function banner(build) {
  return [
    '/*!',
    ' * ' + build.title + ' v' + build.version,
    ' * TVSMART - smart extensions for Lampa',
    ' *',
    ' * Install page: https://luxx777-collab.github.io/tvsmart/',
    ' * Plugin file:  https://luxx777-collab.github.io/tvsmart/' + build.output,
    ' * Source:       https://github.com/luxx777-collab/tvsmart',
    ' * License:      MIT (plugin code); video materials keep their own licenses.',
    ' * Built:        ' + version.updated,
    ' *',
    ' * Generated by tools/build.js - do not edit this file directly.',
    ' */',
    ''
  ].join('\n')
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function main() {
  const results = {}

  BUILDS.forEach(function (build) {
    const entry = path.join(ROOT, build.entry)
    const modules = collect(entry)
    const code = banner(build) + wrap(modules, normalize(entry).replace(/\.js$/, ''))

    fs.writeFileSync(path.join(ROOT, build.output), code, 'utf8')

    results[build.output] = {
      bytes: Buffer.byteLength(code, 'utf8'),
      sha256: sha256(code)
    }

    console.log(build.output + ': ' + results[build.output].bytes + ' bytes, sha256 ' + results[build.output].sha256.slice(0, 16) + '...')
  })

  version.files = results
  fs.writeFileSync(VERSION_FILE, JSON.stringify(version, null, 2) + '\n', 'utf8')

  console.log('version.json updated')
}

main()

#!/usr/bin/env node
/**
 * Minimal static server for local checks and the browser test.
 *
 * GitHub Pages serves .js as application/javascript; this server does the same
 * so the browser test reproduces the real install conditions.
 */
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8'
}

function start(port) {
  return new Promise(resolve => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost')
      let file = path.join(ROOT, decodeURIComponent(url.pathname))

      if (!file.startsWith(ROOT)) {
        response.writeHead(403)
        response.end('forbidden')
        return
      }

      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')

      fs.readFile(file, (error, data) => {
        if (error) {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end('not found: ' + url.pathname)
          return
        }

        response.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*'
        })
        response.end(data)
      })
    })

    server.listen(port || 0, '127.0.0.1', () => resolve(server))
  })
}

module.exports = { start }

if (require.main === module) {
  start(Number(process.env.PORT) || 8123).then(server => {
    console.log('TVSMART dev server: http://127.0.0.1:' + server.address().port + '/')
  })
}

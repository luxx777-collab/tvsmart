'use strict'

const { chromium } = require('playwright')
const { start } = require('../tools/serve')

;(async () => {
  const server = await start(0)
  const base = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })

  const errors = []
  page.on('pageerror', error => errors.push(error.message))

  await page.goto(base + '/', { waitUntil: 'networkidle' })

  const info = await page.evaluate(() => ({
    title: document.title,
    test: document.getElementById('url-test').textContent,
    online: document.getElementById('url-online').textContent,
    clips: document.getElementById('url-clips').textContent,
    badge: document.querySelector('.badge').textContent,
    installLinks: Array.from(document.querySelectorAll('a[href]')).filter(a => /\.js$/.test(a.getAttribute('href'))).length,
    h1: document.querySelector('h1').textContent,
    overflow: document.documentElement.scrollWidth - window.innerWidth
  }))

  if (!/^https:\/\/luxx777-collab\.github\.io\/tvsmart\/clips\.js$/.test(info.clips)) {
    throw new Error('clips install URL is wrong: ' + info.clips)
  }

  console.log(info)

  await page.screenshot({ path: 'tests/artifacts/index.png', fullPage: true })

  console.log('page errors:', errors)

  await browser.close()
  server.close()
})()

#!/usr/bin/env node
/**
 * Browser integration test for test.js and online.js.
 *
 * Chrome is driven by Playwright against a mocked Lampa API. The goal is to
 * check the plugin logic (menus, guards, player payloads, history, diagnostics)
 * without depending on a live Lampa instance or a real TV.
 *
 * Media playback itself is checked separately by tests/playback-check.js.
 */
'use strict'

const path = require('path')
const fs = require('fs')
const assert = require('node:assert')
const { chromium } = require('playwright')

const { start } = require('../../tools/serve')
const { ensure } = require('../vendor-setup')

ensure()

const ROOT = path.resolve(__dirname, '../..')
const ARTIFACTS = path.join(__dirname, 'artifacts')

const catalogJson = fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8')
const clipsJson = fs.readFileSync(path.join(ROOT, 'data', 'clips-demo.json'), 'utf8')

let passed = 0
let failed = 0

function ok(name) {
  passed++
  console.log('  ok   ' + name)
}

function fail(name, error) {
  failed++
  console.error('  FAIL ' + name)
  console.error('       ' + (error && error.message ? error.message : error))
}

async function suite(browser, base, name, run) {
  console.log('\n' + name)

  const context = await browser.newContext()
  const page = await context.newPage()

  const errors = []

  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push('console: ' + message.text())
  })

  await page.route('https://luxx777-collab.github.io/tvsmart/data/catalog.json', route => {
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: catalogJson
    })
  })

  await page.route('https://luxx777-collab.github.io/tvsmart/data/clips-demo.json', route => {
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: clipsJson
    })
  })

  // The VK and RUTUBE providers read a build-time index from Pages. The mock
  // must serve the bundled copies, otherwise the provider logs a network error
  // and the page-errors assertion (correctly) fails.
  await page.route('https://luxx777-collab.github.io/tvsmart/data/sources/vk-index.json', route => {
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: fs.readFileSync(path.join(ROOT, 'data', 'sources', 'vk-index.json'), 'utf8')
    })
  })

  await page.route('https://luxx777-collab.github.io/tvsmart/data/sources/rutube-index.json', route => {
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: fs.readFileSync(path.join(ROOT, 'data', 'sources', 'rutube-index.json'), 'utf8')
    })
  })

  try {
    await run(page, base)
  } catch (error) {
    fail(name, error)

    fs.mkdirSync(ARTIFACTS, { recursive: true })
    await page.screenshot({ path: path.join(ARTIFACTS, name.replace(/\W+/g, '-') + '.png') }).catch(() => {})
  }

  const realErrors = errors.filter(message => !/favicon/i.test(message))

  if (realErrors.length) fail(name + ' (page errors)', new Error(realErrors.join(' | ')))

  await context.close()
}

async function load(page, base, plugin, params) {
  var query = '?plugin=' + plugin

  if (params) {
    for (const key of Object.keys(params)) query += '&' + key + '=' + encodeURIComponent(params[key])
  }

  await page.goto(base + '/tests/browser/fixture.html' + query, { waitUntil: 'load' })
}

;(async () => {
  const server = await start(0)
  const base = 'http://127.0.0.1:' + server.address().port

  const browser = await chromium.launch({ channel: 'chrome', headless: true })

  await suite(browser, base, 'test.js', async page => {
    await load(page, base, 'test.js')

    await page.waitForFunction('window.tvsmart_test_ready === true')
    ok('global guard window.tvsmart_test_ready')

    let noty = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.ok(noty.some(text => text.indexOf('TVSMART Test успешно подключён') > -1), 'connection notice')
    ok('one-time connection notice')

    await page.addScriptTag({ url: '/test.js?reset=&origin=&logged=' })
    await page.waitForTimeout(150)

    noty = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.strictEqual(noty.filter(text => text.indexOf('успешно подключён') > -1).length, 1, 'notice must not repeat')
    ok('repeated load does not duplicate the notice')

    await page.evaluate(() => $('[data-tvsmart-test]').trigger('hover:enter'))

    let titles = await page.evaluate(() => window.__titles())

    for (const expected of [
      'Запустить тестовое видео MP4',
      'Запустить тестовое видео HLS',
      'Смотреть открытый фильм',
      'Проверить доступность источников',
      'Информация о фильме',
      'Информация об устройстве',
      'Диагностика',
      'О плагине',
      'Закрыть'
    ]) {
      assert.ok(titles.indexOf(expected) > -1, 'missing menu item: ' + expected)
    }

    ok('menu contains all required items')

    await page.evaluate(() => window.__choose('Запустить тестовое видео MP4'))

    let plays = await page.evaluate(() => window.__plays)

    assert.strictEqual(plays.length, 1)
    assert.strictEqual(plays[0].url, 'https://archive.org/download/Caminandes1LlamaDrama/01_llama_drama_1080p.mp4')
    ok('MP4 launches through Lampa.Player.play')

    await page.evaluate(() => {
      window.__video.currentTime = 2
      window.__video.duration = 60
      Lampa.PlayerVideo.listener.send('timeupdate', { current: 2, duration: 60 })
    })

    await page.evaluate(() => $('[data-tvsmart-test]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Диагностика'))

    const diagnostics = await page.evaluate(() => window.__modalText())

    for (const expected of ['Версия плагина', 'Версия Lampa', 'Платформа', 'Старт воспроизведения', 'мс']) {
      assert.ok(diagnostics.indexOf(expected) > -1, 'missing diagnostics row: ' + expected)
    }

    ok('diagnostics include version, Lampa, platform and start timing')

    await page.evaluate(() => {
      const buttons = window.__modal.buttons
      const clear = buttons.filter(button => button.name === 'Очистить')[0]
      clear.onSelect()
    })

    await page.evaluate(() => $('[data-tvsmart-test]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Диагностика'))

    const cleared = await page.evaluate(() => window.__modalText())

    assert.ok(cleared.indexOf('Нет данных - видео ещё не запускалось') > -1)
    ok('diagnostics can be cleared')

    await page.evaluate(() => $('[data-tvsmart-test]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Информация о фильме'))

    const movieModal = await page.evaluate(() => window.__modalText())

    assert.ok(movieModal.indexOf('Нет данных') > -1)
    ok('movie info says "Нет данных" without a card')

    await page.reload({ waitUntil: 'load' })
    await page.waitForFunction('window.tvsmart_test_ready === true')

    noty = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.strictEqual(noty.filter(text => text.indexOf('успешно подключён') > -1).length, 0, 'notice repeated after reload')
    ok('notice is not repeated after reload (persistent storage)')
  })

  await suite(browser, base, 'online.js', async page => {
    await load(page, base, 'online.js', { input: 'edit' })

    await page.waitForFunction('window.tvsmart_online_ready === true')
    ok('global guard window.tvsmart_online_ready')

    const components = await page.evaluate(() => Object.keys(window.__components))

    assert.ok(components.indexOf('tvsmart') > -1)
    ok('settings component registered')

    const params = await page.evaluate(() => (window.__params.tvsmart || []).map(item => item.param.name))

    for (const name of [
      'tvsmart_online_enabled',
      'tvsmart_online_card',
      'tvsmart_online_menu',
      'tvsmart_online_quality',
      'tvsmart_online_voice',
      'tvsmart_online_provider',
      'tvsmart_online_direct',
      'tvsmart_online_vk_url',
      'tvsmart_online_lampac'
    ]) {
      assert.ok(params.indexOf(name) > -1, 'missing setting ' + name)
    }

    ok('settings params are registered')

    const plugin = await page.evaluate(() => {
      const item = Lampa.Manifest.plugins[0]

      return {
        name: item.name,
        type: item.type,
        hasContextMenu: typeof item.onContextMenu === 'function',
        hasContextLaunch: typeof item.onContextLauch === 'function'
      }
    })

    assert.strictEqual(plugin.name, 'TVSMART')
    assert.strictEqual(plugin.type, 'video')
    assert.ok(plugin.hasContextMenu)
    assert.ok(plugin.hasContextLaunch)
    ok('registered in Lampa context menu (Manifest.plugins)')

    const card = {
      id: 123,
      title: 'Сита поёт блюз',
      original_title: 'Sita Sings the Blues',
      release_date: '2008-01-01',
      source: 'tmdb'
    }

    await page.evaluate(card => {
      const body = $('<div class="full-start-new"><div class="full-start-new__buttons">' +
        '<div class="full-start__button selector button--play"><span>Смотреть</span></div></div></div>')

      $('body').append(body)
      Lampa.Listener.send('full', { type: 'complite', body, data: { movie: card } })
    }, card)

    const buttons = await page.evaluate(() => $('[data-tvsmart-online-button]').length)

    assert.strictEqual(buttons, 1)
    ok('TVSMART button is added to the full movie card')

    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))

    let titles = await page.evaluate(() => window.__titles())

    for (const expected of [
      'Смотреть',
      'Источники',
      'Качество',
      'Озвучка',
      'Субтитры',
      'Другие варианты',
      'Информация о фильме',
      'Обновить поиск',
      'Открытый каталог',
      'Прямая ссылка',
      'Настройки',
      'Диагностика',
      'Закрыть'
    ]) {
      assert.ok(titles.indexOf(expected) > -1, 'missing card menu item: ' + expected)
    }

    ok('card menu contains all spec items')

    // --- installed Online MOD is launched from the card menu -----------
    assert.ok(titles.indexOf('Online MOD') > -1, 'missing card menu item: Online MOD')

    await page.evaluate(() => window.__choose('Online MOD'))

    let notyTexts = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.ok(notyTexts.some(text => /Online MOD не установлен/.test(text)), 'missing-extension notice')
    ok('Online MOD without the extension shows a notice')

    const launched = await page.evaluate(() => {
      window.__onlineModCard = null

      Lampa.Manifest.plugins.push({
        type: 'video',
        version: 'test',
        name: 'Online MOD',
        component: 'online_mod',
        onContextMenu: function () { return { name: 'Online MOD', description: '' } },
        onContextLauch: function (item) { window.__onlineModCard = item }
      })

      window.__choose('Online MOD')

      const card = window.__onlineModCard

      return card ? { id: card.id, title: card.title } : null
    })

    assert.ok(launched, 'onContextLauch was not called')
    assert.strictEqual(launched.id, card.id)
    assert.strictEqual(launched.title, card.title)
    ok('Online MOD receives the original card')

    // --- installed VK Video Plugin is launched with its own search -----
    assert.ok(titles.indexOf('Искать в VK Видео') > -1, 'missing card menu item: Искать в VK Видео')

    await page.evaluate(() => window.__choose('Искать в VK Видео'))

    notyTexts = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.ok(notyTexts.some(text => /VK Video Plugin не установлен/.test(text)), 'missing VK plugin notice')
    ok('VK Video search without the plugin shows a notice')

    // No getter for registered search sources in Lampa: without a captured
    // source the plugin's own screen is used and the limit is recorded.
    const vkFallback = await page.evaluate(card => {
      window.__activity.length = 0
      window.__components_get.vkvideo_search = function () {}

      window.__choose('Искать в VK Видео')

      const activity = window.__activity[0]

      delete window.__components_get.vkvideo_search

      const diag = JSON.parse(window.localStorage.getItem('lampa_tvsmart_online_diag') || '[]')

      return { activity: activity || null, diag: diag.map(item => item.m || '').join(' | ') }
    }, card)

    assert.ok(vkFallback.activity, 'Lampa.Activity.push was not called')
    assert.strictEqual(vkFallback.activity.component, 'vkvideo_search')
    assert.strictEqual(vkFallback.activity.url, '')
    assert.strictEqual(vkFallback.activity.page, 1)
    assert.ok(/Сита поёт блюз \(2008\)/.test(vkFallback.activity.query), vkFallback.activity.query)
    assert.ok(/Lampa\.Search не отдаёт список источников/.test(vkFallback.diag), vkFallback.diag)
    ok('VK Video fallback screen keeps the date query and records the Lampa API limit')

    // Registered VK search source is used directly: TVSMART shows its results.
    const vkResults = await page.evaluate(() => {
      window.__vkSelected = null

      const source = {
        title: 'VK Видео',
        params: {},
        search: function (params, oncomplite) {
          window.__vkQuery = params.query

          oncomplite([{
            title: 'VK Видео',
            results: [
              { id: '-1_101', title: 'Сита поёт блюз (2008) полный фильм', channel: 'Кино', duration: 4920, views: 1200 },
              { id: '-1_102', title: 'Sita Sings the Blues 2008', channel: 'Archive', duration: 4900, views: 42 }
            ]
          }])
        },
        onSelect: function (params, close) { window.__vkSelected = params.element }
      }

      Lampa.Search.addSource(source)

      window.__choose('Искать в VK Видео')
      window.__choose('Сита поёт блюз (2008) полный фильм')

      return {
        query: window.__vkQuery,
        titles: window.__titles(),
        selected: window.__vkSelected ? window.__vkSelected.id : null
      }
    })

    assert.strictEqual(decodeURIComponent(vkResults.query), 'Сита поёт блюз (2008)')
    assert.ok(vkResults.titles.indexOf('Сита поёт блюз (2008) полный фильм') > -1, vkResults.titles.join(' | '))
    assert.ok(vkResults.titles.indexOf('Sita Sings the Blues 2008') > -1, vkResults.titles.join(' | '))
    assert.strictEqual(vkResults.selected, '-1_101')
    ok('registered VK source feeds TVSMART results and opens the chosen video')

    const seriesQuery = await page.evaluate(() => {
      const series = {
        id: 321,
        name: 'Тестовый сериал',
        original_name: 'Test Series',
        first_air_date: '2019-05-01',
        source: 'tmdb'
      }

      Lampa.Storage.set('tvsmart_online_series:321|тестовый сериал', JSON.stringify({ season: 2, episode: 7 }))

      const body = $('<div class="full-start-new tvsmart-test-series"><div class="full-start-new__buttons"></div></div>')

      $('body').append(body)
      Lampa.Listener.send('full', { type: 'complite', body, data: { movie: series } })

      $('.tvsmart-test-series [data-tvsmart-online-button]').trigger('hover:enter')

      window.__vkQuery = ''

      window.__choose('Искать в VK Видео')

      const query = window.__vkQuery

      $('.tvsmart-test-series').remove()

      return query ? decodeURIComponent(query) : ''
    })

    assert.ok(/Тестовый сериал \(2019\) сезон 2 серия 7/.test(seriesQuery), seriesQuery)
    ok('VK Video query uses the chosen season and episode: ' + seriesQuery)

    // --- dynamic RUTUBE search ----------------------------------------
    assert.ok(titles.indexOf('Искать в RUTUBE') > -1, 'missing card menu item: Искать в RUTUBE')

    // No relay and no own server: the plugin must ask the official API through
    // Lampa.Reguest.native. The network layer is faked so provider code runs.
    await page.route('https://rutube.ru/api/search/video/**', route => {
      route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({
          results: [{
            id: '3803df2d3bf704500ae5680370b55680',
            title: 'Тестовый фильм (2024) / Test Movie',
            duration: 9960,
            is_official: true,
            author: { name: 'Кино' },
            thumbnail_url: 'https://pic.rtbcdn.ru/x.jpg',
            is_hidden: false,
            is_deleted: false
          }]
        })
      })
    })

    await page.evaluate(() => {
      window.__select = null
      window.__nativeRequests = []
    })

    await page.evaluate(() => $('[data-tvsmart-online-button]').first().trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Искать в RUTUBE'))
    await page.waitForFunction('window.__select && window.__select.title && /RUTUBE/.test(window.__select.title) && /найдено 1/.test(window.__select.title)', null, { timeout: 30000 })

    const rutubeTitles = await page.evaluate(() => window.__titles())

    assert.ok(rutubeTitles.some(title => /Тестовый фильм \(2024\)/.test(title)), rutubeTitles.join(' | '))
    assert.ok(rutubeTitles.indexOf('Открыть поиск на rutube.ru') > -1, 'missing official search page escape hatch')
    const nativeUrls = await page.evaluate(() => window.__nativeRequests || [])

    assert.ok(nativeUrls.some(url => /^https:\/\/rutube\.ru\/api\/search\/video\//.test(url)), nativeUrls.join(' | '))
    ok('RUTUBE live search uses Lampa.Reguest.native on the official API and lists the film')

    // Selecting a result must open the official embed layer. The embed URL is
    // mocked so the assertion checks the plugin's own behaviour, not RUTUBE's
    // network. Real playback is proven separately by tests/playback-check.js.
    await page.route('https://rutube.ru/play/embed/**', route => {
      route.fulfill({ status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: '<!doctype html><title>RUTUBE embed mock</title>' })
    })

    await page.evaluate(() => window.__choose('Тестовый фильм (2024)'))
    await page.waitForFunction('!!document.querySelector(".tvsmart-rutube__frame")', null, { timeout: 15000 })

    const rutubeLiveSrc = await page.evaluate(() => {
      const frame = document.querySelector('.tvsmart-rutube__frame')
      return frame ? frame.getAttribute('src') : ''
    })

    assert.ok(/^https:\/\/rutube\.ru\/play\/embed\/3803df2d3bf704500ae5680370b55680/.test(rutubeLiveSrc), rutubeLiveSrc)
    ok('chosen live RUTUBE film opens the official embed player')

    await page.evaluate(() => {
      const button = document.querySelector('.tvsmart-rutube__close')
      if (button) button.click()
    })

    // Return to the first card so the rest of the flow keeps its menu.
    await page.evaluate(() => $('[data-tvsmart-online-button]').first().trigger('hover:enter'))

    await page.evaluate(() => window.__choose('Смотреть'))
    await page.waitForFunction('window.__plays.length >= 1', null, { timeout: 30000 })

    let plays = await page.evaluate(() => window.__plays)

    assert.ok(/archive\.org\/download\/Sita_Sings_the_Blues\//.test(plays[plays.length - 1].url), plays[plays.length - 1].url)
    ok('card playback resolves Sita to a real archive.org stream')

    const quality = await page.evaluate(() => Object.keys(window.__plays[window.__plays.length - 1].quality || {}))

    assert.ok(quality.length >= 2, 'quality map should list several renditions: ' + quality.join(','))
    ok('player receives a multi-quality map (' + quality.join(', ') + ')')

    await page.evaluate(() => {
      window.__video.currentTime = 65
      window.__video.duration = 4891
      Lampa.PlayerVideo.listener.send('timeupdate', { current: 65, duration: 4891 })
      Lampa.PlayerVideo.listener.send('videosize', { width: 1280, height: 720 })
      Lampa.Player.listener.send('destroy', {})
    })

    const timing = await page.evaluate(() => {
      const raw = window.localStorage.getItem('lampa_tvsmart_online_timing')

      return raw ? JSON.parse(raw) : null
    })

    assert.ok(timing && timing.ms >= 0)
    ok('time to first frame is measured')

    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))

    titles = await page.evaluate(() => window.__select.items.map(item => item.title + ' :: ' + (item.subtitle || '')))

    assert.ok(titles[0].indexOf('Продолжить') === 0, titles[0])
    assert.ok(titles[0].indexOf('1:05') > -1, titles[0])
    ok('Продолжить appears with the real saved position')

    // --- wrong match protection -------------------------------------
    await page.evaluate(() => {
      Lampa.Manifest.plugins[0].onContextLauch({
        id: 999,
        title: 'Сита поёт блюз',
        original_title: 'Sita Sings the Blues',
        release_date: '2026-01-01',
        source: 'tmdb'
      })
    })

    await page.evaluate(() => window.__choose('Смотреть с начала'))
    await page.waitForFunction(() => window.__modal && /не найдены|Точного совпадения/.test(window.__modalText()), null, { timeout: 30000 })

    const wrongYearModal = await page.evaluate(() => window.__modalText())

    assert.ok(/не найдены|Точного совпадения/.test(wrongYearModal))
    ok('a 2026 card does not auto-play the 2008 film')

    await page.evaluate(() => window.__modal.buttons.filter(button => button.name === 'Закрыть')[0].onSelect())

    // --- real index providers: a VK card resolves from the index -------
    // "Вий" (1967) is a real Mosfilm film in data/sources/vk-index.json. The
    // flow must reach the official VK embed without a manual URL.
    const vkCard = {
      id: 777,
      title: 'Вий',
      original_title: 'Вий',
      release_date: '1967-01-01',
      source: 'tmdb'
    }

    async function launchCard() {
      await page.evaluate(card => {
        const body = $('<div class="full-start-new"><div class="full-start-new__buttons">' +
          '<div class="full-start__button selector button--play"><span>Смотреть</span></div></div></div>')

        $('body').append(body)
        Lampa.Listener.send('full', { type: 'complite', body, data: { movie: card } })
      }, vkCard)

      await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
      await page.waitForFunction(() => window.__select && window.__select.items &&
        window.__select.items.some(item => /Смотреть/.test(item.title)), null, { timeout: 30000 })
    }

    await launchCard()

    const vkMenu = await page.evaluate(() => window.__titles())

    assert.ok(vkMenu.some(title => /Сезоны и серии/.test(title)), 'the card menu must offer seasons/episodes')
    ok('a real card shows the series/season entry')

    // --- it actually plays through the official VK embed ---------------
    await page.evaluate(() => {
      const titles = window.__select.items.map(item => item.title)

      window.__choose(titles.indexOf('Смотреть') > -1 ? 'Смотреть' : 'Смотреть с начала')
    })

    await page.waitForFunction(() => document.getElementById('tvsmart-embed-layer'), null, { timeout: 60000 })

    const vkPlay = await page.evaluate(() => {
      const frame = document.querySelector('#tvsmart-embed-layer iframe')

      return { exists: !!frame, src: frame ? frame.getAttribute('src') : '' }
    })

    assert.ok(vkPlay.exists, 'VK embed layer must open for a real card')
    assert.ok(/^https:\/\/vk\.com\/video_ext\.php\?oid=-20286388&id=\d+&hash=[a-f0-9]+$/.test(vkPlay.src), vkPlay.src)
    ok('a real card plays through the official VK embed with an access hash')

    await page.evaluate(() => {
      const layer = document.getElementById('tvsmart-embed-layer')

      if (layer) layer.remove()

      document.body.classList.remove('tvsmart-embed-open')
    })

    // --- Back cancels a pending request -----------------------------
    const cancelled = await page.evaluate(async () => {
      const before = window.__plays.length

      Lampa.Manifest.plugins[0].onContextLauch({
        id: 555,
        title: 'Броненосец Потёмкин',
        original_title: 'Броненосец Потёмкин',
        release_date: '1925-01-01',
        source: 'tmdb'
      })

      // Close the card menu via onBack BEFORE resolution completes.
      const options = window.__select

      if (options.onBack) options.onBack()

      await new Promise(resolve => setTimeout(resolve, 2500))

      return { before, after: window.__plays.length }
    })

    assert.strictEqual(cancelled.after, cancelled.before, 'no player may open after Back')
    ok('Back cancels a pending card request (no player opens)')

    // --- catalog -----------------------------------------------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Открытый каталог'))
    await page.waitForFunction(() => window.__select && window.__select.title.indexOf('Открытый каталог') > -1)

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Сита поёт блюз') > -1)
    assert.ok(titles.indexOf('Ночь живых мертвецов') > -1)
    assert.ok(titles.indexOf('Броненосец Потёмкин') > -1)
    ok('open catalog lists real full-length films')

    await page.evaluate(() => window.__choose('Сита поёт блюз'))

    titles = await page.evaluate(() => window.__select.items.map(item => item.title + ' :: ' + (item.subtitle || '')))

    const qualitiesLine = titles.join(' | ')

    assert.ok(/1080p\s*\/\s*720p\s*\/\s*480p/.test(qualitiesLine), qualitiesLine)
    ok('catalog card shows the real available qualities')

    await page.evaluate(() => window.__choose('Информация'))

    const info = await page.evaluate(() => window.__modalText())

    assert.ok(info.indexOf('CC0 1.0') > -1)
    assert.ok(info.indexOf('archive.org') > -1)
    assert.ok(info.indexOf('Полнометражный фильм') > -1)
    assert.ok(info.indexOf('Nina Paley') > -1)
    ok('catalog card shows licence, author, source page and film type')

    await page.evaluate(() => window.__modal.buttons.filter(button => button.name === 'Закрыть')[0].onSelect())

    await page.evaluate(() => window.__choose('Смотреть с начала'))
    await page.waitForFunction(() => window.__plays.length >= 1, null, { timeout: 30000 })

    plays = await page.evaluate(() => window.__plays)

    assert.ok(/Sita_Sings_the_Blues_1080p\.mp4|Sita_Sings_the_Blues_720p\.mp4|Sita_Sings_the_Blues_480p/.test(plays[plays.length - 1].url))
    ok('catalog playback of Sita uses the best real rendition')

    // --- quality switch ---------------------------------------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Открытый каталог'))
    await page.waitForFunction(() => window.__select && window.__select.title.indexOf('Открытый каталог') > -1)
    await page.evaluate(() => window.__choose('Сита поёт блюз'))
    await page.evaluate(() => window.__choose('Качество'))
    await page.waitForFunction(() => window.__select && window.__select.title.indexOf('качество') > -1, null, { timeout: 30000 })

    titles = await page.evaluate(() => window.__titles())

    for (const expected of ['Full HD', 'HD', '480p', 'Назад']) {
      assert.ok(titles.indexOf(expected) > -1, 'missing quality ' + expected + ' in ' + titles.join(', '))
    }

    ok('quality menu lists Full HD, HD and 480p')

    const countBefore = await page.evaluate(() => window.__plays.length)

    await page.evaluate(() => window.__choose('HD'))
    await page.waitForFunction(n => window.__plays.length > n, countBefore, { timeout: 30000 })

    plays = await page.evaluate(() => window.__plays)

    assert.ok(/Sita_Sings_the_Blues_720p\.mp4/.test(plays[plays.length - 1].url), plays[plays.length - 1].url)
    ok('choosing HD plays the 720p file specifically')

    // --- VK manual URL ----------------------------------------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Источники'))
    await page.evaluate(() => window.__choose('VK Видео по ссылке'))

    await page.evaluate(() => window.__enterInput('https://vk.com/video-20286388_456240654'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Смотреть в плеере VK') > -1)
    assert.ok(titles.indexOf('Открыть страницу VK') > -1)
    ok('a VK URL opens the VK mode menu (embed + official page)')

    await page.evaluate(() => window.__choose('Смотреть в плеере VK'))

    const embed = await page.evaluate(() => {
      const layer = document.getElementById('tvsmart-embed-layer')
      const frame = layer && layer.querySelector('iframe')

      return {
        exists: !!layer,
        src: frame ? frame.getAttribute('src') : '',
        sandbox: frame ? frame.getAttribute('sandbox') : ''
      }
    })

    assert.ok(embed.exists, 'embed layer must exist')
    assert.strictEqual(embed.src, 'https://vk.com/video_ext.php?oid=-20286388&id=456240654')
    assert.ok(embed.sandbox.indexOf('allow-scripts') > -1)
    ok('VK embed layer uses the official video_ext URL in a sandboxed iframe')

    const removed = await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }))

      return {
        layer: !!document.getElementById('tvsmart-embed-layer'),
        body: document.body.classList.contains('tvsmart-embed-open')
      }
    })

    assert.strictEqual(removed.layer, false)
    assert.strictEqual(removed.body, false)
    ok('Back closes the embed and removes iframe + layer')

    // --- RUTUBE manual URL ------------------------------------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Источники'))
    await page.evaluate(() => window.__choose('RUTUBE по ссылке'))

    await page.evaluate(() => window.__enterInput('https://rutube.ru/video/1a7baf7b3eb80925774b0174b1e2c0f9/'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Смотреть в плеере RUTUBE') > -1)
    assert.ok(titles.indexOf('Открыть страницу RUTUBE') > -1)
    ok('a RUTUBE URL opens the RUTUBE mode menu (embed + official page)')

    await page.evaluate(() => window.__choose('Смотреть в плеере RUTUBE'))

    const rutubeEmbed = await page.evaluate(() => {
      const layer = document.getElementById('tvsmart-rutube-layer')
      const frame = layer && layer.querySelector('iframe')

      return {
        exists: !!layer,
        src: frame ? frame.getAttribute('src') : '',
        sandbox: frame ? frame.getAttribute('sandbox') : ''
      }
    })

    assert.ok(rutubeEmbed.exists, 'RUTUBE layer must exist')
    assert.strictEqual(rutubeEmbed.src, 'https://rutube.ru/play/embed/1a7baf7b3eb80925774b0174b1e2c0f9')
    assert.ok(rutubeEmbed.sandbox.indexOf('allow-scripts') > -1)
    ok('RUTUBE embed layer uses the official /play/embed URL in a sandboxed iframe')

    const rutubeRemoved = await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }))

      return {
        layer: !!document.getElementById('tvsmart-rutube-layer'),
        body: document.body.classList.contains('tvsmart-rutube-open')
      }
    })

    assert.strictEqual(rutubeRemoved.layer, false)
    assert.strictEqual(rutubeRemoved.body, false)
    ok('Back closes the RUTUBE embed and removes iframe + layer')

    // --- direct link through the verified keyboard API ---------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Прямая ссылка'))

    const inputMode = await page.evaluate(() => window.__inputMode)

    assert.strictEqual(inputMode, 'edit')

    const inputParams = await page.evaluate(() => window.__inputParams)

    assert.ok(inputParams && typeof inputParams.value === 'string')
    ok('direct link uses Lampa.Input.edit on the verified Lampa API')

    await page.evaluate(() => window.__enterInput('https://media.w3.org/2010/05/bunny/movie.mp4'))

    const direct = await page.evaluate(() => Lampa.Storage.field('tvsmart_online_direct'))

    assert.strictEqual(direct, 'https://media.w3.org/2010/05/bunny/movie.mp4')
    ok('direct URL is saved through Lampa.Input.edit')

    // --- diagnostics ------------------------------------------------
    await page.evaluate(() => $('[data-tvsmart-online-button]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Диагностика'))

    const diagnostics = await page.evaluate(() => window.__modalText())

    for (const expected of [
      'Версия TVSMART Online',
      'Клавиатура Lampa',
      'Схема',
      'Internet Archive',
      'VK Видео',
      'Кеши',
      'Поиск',
      'Потоки',
      'Веса'
    ]) {
      assert.ok(diagnostics.indexOf(expected) > -1, 'missing diagnostics: ' + expected)
    }

    ok('diagnostics show version, keyboard API, catalog schema, archive, VK, caches')
  })

  // The same plugin must work with the legacy callable Lampa.Input.
  await suite(browser, base, 'online.js (legacy keyboard)', async page => {
    await load(page, base, 'online.js', { input: 'callable' })

    await page.waitForFunction('window.tvsmart_online_ready === true')

    await page.evaluate(() => {
      Lampa.Manifest.plugins[0].onContextLauch({
        id: 42,
        title: 'Sintel',
        original_title: 'Sintel',
        release_date: '2010-01-01',
        source: 'tmdb'
      })
    })

    await page.evaluate(() => window.__choose('Открытый каталог'))

    // Return to the card menu path that owns the direct-link entry.
    await page.evaluate(() => window.__choose('Прямая ссылка'))

    const opened = await page.evaluate(() => !!window.__input)

    assert.strictEqual(opened, true)
    ok('legacy callable Lampa.Input still opens the keyboard')

    await page.evaluate(() => window.__input.onSearch('https://example.org/movie.mp4'))

    const saved = await page.evaluate(() => Lampa.Storage.field('tvsmart_online_direct'))

    assert.strictEqual(saved, 'https://example.org/movie.mp4')
    ok('legacy callable Lampa.Input value is saved')
  })

  // Without any keyboard API the plugin must say so instead of crashing.
  await suite(browser, base, 'online.js (no keyboard)', async page => {
    await load(page, base, 'online.js', { input: 'none' })

    await page.waitForFunction('window.tvsmart_online_ready === true')

    await page.evaluate(() => {
      Lampa.Manifest.plugins[0].onContextLauch({
        id: 43,
        title: 'Sintel',
        original_title: 'Sintel',
        release_date: '2010-01-01',
        source: 'tmdb'
      })
    })

    await page.evaluate(() => window.__choose('Прямая ссылка'))

    const noty = await page.evaluate(() => window.__noty.map(item => item.text))

    assert.ok(noty.some(text => /клавиатур/i.test(text)), noty.join(' | '))
    ok('missing keyboard API is reported clearly, without a crash')
  })

  await suite(browser, base, 'clips.js', async page => {
    await load(page, base, 'clips.js')

    await page.waitForFunction('window.tvsmart_clips_ready === true')
    ok('global guard window.tvsmart_clips_ready')

    const components = await page.evaluate(() => Object.keys(window.__components))

    assert.ok(components.indexOf('tvsmart_clips') > -1)
    ok('settings component registered')

    const params = await page.evaluate(() => (window.__params.tvsmart_clips || []).map(item => item.param.name))

    for (const name of ['tvsmart_clips_enabled', 'tvsmart_clips_page_size', 'tvsmart_clips_diagnostics']) {
      assert.ok(params.indexOf(name) > -1, 'missing setting ' + name)
    }

    ok('settings params are registered')

    const plugin = await page.evaluate(() => {
      const item = Lampa.Manifest.plugins[0]

      return {
        name: item.name,
        type: item.type,
        menu: typeof item.onContextMenu === 'function',
        launch: typeof item.onContextLauch === 'function'
      }
    })

    assert.strictEqual(plugin.name, 'TVSMART Clips')
    assert.strictEqual(plugin.type, 'video')
    assert.ok(plugin.menu)
    assert.ok(plugin.launch)
    ok('registered in context menu')

    await page.waitForTimeout(1600)

    assert.strictEqual(await page.evaluate(() => $('[data-tvsmart-clips]').length), 1)
    ok('main menu entry is added exactly once')

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))

    let titles = await page.evaluate(() => window.__titles())

    for (const expected of ['Поиск', 'Категории', 'Своя HTTPS-ссылка', 'Сведения и диагностика', 'Закрыть']) {
      assert.ok(titles.indexOf(expected) > -1, 'missing catalog item: ' + expected)
    }

    ok('catalog root contains search, categories, direct link, diagnostics')

    assert.ok(titles.indexOf('Sintel') > -1)
    assert.ok(titles.indexOf('Elephants Dream') > -1)
    ok('catalog shows real neutral clips')

    await page.evaluate(() => window.__choose('Sintel'))

    titles = await page.evaluate(() => window.__titles())

    assert.deepStrictEqual(titles.slice(0, 3), ['Смотреть', 'Сведения', 'Назад'])
    ok('clip screen offers watch, info, back')

    await page.evaluate(() => window.__choose('Смотреть'))

    const plays = await page.evaluate(() => window.__plays)

    assert.strictEqual(plays.length, 1)
    assert.ok(plays[0].url.indexOf('archive.org/download/Sintel/') > -1, plays[0].url)
    ok('MP4 launches through Lampa.Player.play with the real URL')

    await page.evaluate(() => {
      window.__video.currentTime = 6
      window.__video.duration = 888
      Lampa.PlayerVideo.listener.send('timeupdate', { current: 6, duration: 888 })
      Lampa.Player.listener.send('destroy', {})
    })

    const proof = await page.evaluate(() => {
      const raw = window.localStorage.getItem('lampa_tvsmart_clips_proof')

      return raw ? JSON.parse(raw) : null
    })

    assert.ok(proof && proof.position === 6, 'proof position')
    assert.ok(proof.firstFrameMs > 0, 'first frame measured')
    assert.strictEqual(proof.fiveSeconds, true)
    ok('playback proof records first frame and 5+ seconds')

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Сведения и диагностика'))

    const diagnostics = await page.evaluate(() => window.__modalText())

    for (const expected of ['Плеер Lampa', 'Каталог', 'Записей', 'Просмотрено 5+ секунд', 'Первых кадров']) {
      assert.ok(diagnostics.indexOf(expected) > -1, 'missing diagnostics: ' + expected)
    }

    ok('diagnostics show player, catalog and playback counters')

    await page.evaluate(() => window.__modal.buttons.filter(button => button.name === 'Закрыть')[0].onSelect())

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Поиск'))
    await page.evaluate(() => window.__enterInput('elephants'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Elephants Dream') > -1)
    assert.strictEqual(titles.indexOf('Sintel'), -1)
    ok('local search filters the catalog')

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Категории'))
    await page.evaluate(() => window.__choose('Фантастика'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Elephants Dream') > -1)
    assert.strictEqual(titles.indexOf('Sintel'), -1)
    ok('category filter works')

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Своя HTTPS-ссылка'))
    await page.evaluate(() => window.__enterInput('http://example.org/video.mp4'))

    // The plugin refuses HTTP and keeps the catalog open; no clip screen.
    const refused = await page.evaluate(() => ({
      titles: window.__titles(),
      noty: window.__noty.map(item => item.text)
    }))

    assert.ok(refused.noty.some(text => /HTTPS/i.test(text)), refused.noty.join(' | '))
    assert.ok(refused.titles.indexOf('Смотреть') === -1, 'HTTP must not open a watch screen')
    ok('non-HTTPS direct link is refused')

    // Reopen the keyboard: real Lampa creates a fresh keyboard each time, so a
    // confirmed value cannot leak into the next entry.
    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Своя HTTPS-ссылка'))
    await page.evaluate(() => window.__enterInput('https://example.org/video.mp4'))

    titles = await page.evaluate(() => window.__titles())

    assert.deepStrictEqual(titles.slice(0, 3), ['Смотреть', 'Сведения', 'Назад'])
    ok('HTTPS direct link opens the clip screen')

    await page.evaluate(() => window.__choose('Смотреть'))

    const directPlays = await page.evaluate(() => window.__plays)

    assert.strictEqual(directPlays[directPlays.length - 1].url, 'https://example.org/video.mp4')
    ok('direct link plays the exact URL')

    await page.evaluate(() => $('[data-tvsmart-clips]').trigger('hover:enter'))
    await page.evaluate(() => window.__choose('Закрыть'))

    assert.strictEqual(await page.evaluate(() => window.__selects.length > 0), true)
    ok('Back/Close returns without errors')

    await page.reload({ waitUntil: 'load' })
    await page.waitForFunction('window.tvsmart_clips_ready === true')
    await page.waitForTimeout(1600)

    assert.strictEqual(await page.evaluate(() => $('[data-tvsmart-clips]').length), 1)
    ok('no duplicate menu entry after reload')
  })

  await browser.close()
  server.close()

  console.log(`\n${passed} passed, ${failed} failed`)

  if (failed) process.exit(1)
})().catch(error => {
  console.error(error)
  process.exit(1)
})

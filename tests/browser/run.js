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

async function load(page, base, plugin) {
  await page.goto(base + '/tests/browser/fixture.html?plugin=' + plugin, { waitUntil: 'load' })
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
    await load(page, base, 'online.js')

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
      title: 'Elephants Dream',
      original_title: 'Elephants Dream',
      release_date: '2006-01-01',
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
      'Выбрать источник',
      'Качество',
      'Озвучка',
      'Другие варианты',
      'Открытый каталог',
      'Прямая ссылка',
      'Настройки',
      'Диагностика',
      'Закрыть'
    ]) {
      assert.ok(titles.indexOf(expected) > -1, 'missing card menu item: ' + expected)
    }

    ok('card menu contains all required items')

    await page.evaluate(() => window.__choose('Смотреть'))
    await page.waitForFunction('window.__plays.length === 1')

    let plays = await page.evaluate(() => window.__plays)

    assert.ok(plays[0].url.indexOf('archive.org/download/ElephantsDream/') > -1, plays[0].url)
    ok('card playback uses a real archive.org stream')

    await page.evaluate(() => {
      window.__video.currentTime = 65
      window.__video.duration = 654
      Lampa.PlayerVideo.listener.send('timeupdate', { current: 65, duration: 654 })
      Lampa.PlayerVideo.listener.send('videosize', { width: 1024, height: 576 })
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

    assert.ok(titles[0].indexOf('Продолжить просмотр') === 0, titles[0])
    assert.ok(titles[0].indexOf('1:05') > -1, titles[0])
    ok('continue watching appears with real position')

    await page.evaluate(() => window.__choose('Открытый каталог'))
    await page.waitForFunction(() => window.__select && window.__select.title.indexOf('Открытый каталог') > -1)

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Big Buck Bunny') > -1)
    assert.ok(titles.indexOf('Sintel') > -1)
    ok('open catalog lists real films')

    await page.evaluate(() => window.__choose('Big Buck Bunny'))
    await page.evaluate(() => window.__choose('Информация'))

    const info = await page.evaluate(() => window.__modalText())

    assert.ok(info.indexOf('CC BY 3.0') > -1)
    assert.ok(info.indexOf('archive.org') > -1)
    ok('catalog card shows license and real source page')

    await page.evaluate(() => window.__modal.buttons.filter(button => button.name === 'Закрыть')[0].onSelect())
    await page.evaluate(() => window.__choose('Назад'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Настройки') > -1, 'catalog root must expose settings')

    await page.evaluate(() => window.__choose('Настройки'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Приоритет качества') > -1)
    assert.ok(titles.indexOf('Lampac') > -1)
    ok('quick settings are available from the card menu')

    await page.evaluate(() => window.__choose('Пункт в главном меню'))
    await page.waitForTimeout(500)

    const menuItems = await page.evaluate(() => $('[data-tvsmart-online]').length)

    assert.strictEqual(menuItems, 1)
    ok('main menu entry can be enabled from settings')

    await page.evaluate(() => $('[data-tvsmart-online]').trigger('hover:enter'))
    await page.waitForFunction(() => window.__select && window.__select.title.indexOf('Открытый каталог') > -1)
    await page.evaluate(() => window.__choose('Диагностика'))

    const diagnostics = await page.evaluate(() => window.__modalText())

    for (const expected of ['Версия TVSMART Online', 'Каталог', 'Провайдеры', 'Lampac', 'требует подключения', 'Веса']) {
      assert.ok(diagnostics.indexOf(expected) > -1, 'missing diagnostics: ' + expected)
    }

    ok('diagnostics show catalog, providers, Lampac status and ranking weights')

    await page.evaluate(() => window.__modal.buttons.filter(button => button.name === 'Закрыть')[0].onSelect())

    await page.evaluate(() => {
      const plugin = Lampa.Manifest.plugins[0]

      plugin.onContextLauch({
        id: 321,
        title: 'Sintel',
        original_title: 'Sintel',
        release_date: '2010-01-01',
        source: 'tmdb'
      })
    })

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Смотреть') > -1)
    ok('context menu entry opens the same TVSMART menu')

    await page.evaluate(() => window.__choose('Прямая ссылка'))
    await page.evaluate(() => window.__input.onSearch('https://media.w3.org/2010/05/bunny/movie.mp4'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Смотреть') > -1)
    assert.ok(titles.indexOf('Проверить доступность') > -1)

    const direct = await page.evaluate(() => Lampa.Storage.field('tvsmart_online_direct'))

    assert.strictEqual(direct, 'https://media.w3.org/2010/05/bunny/movie.mp4')
    ok('direct URL is saved and accepted when HTTPS')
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
    await page.evaluate(() => window.__input.onSearch('elephants'))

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
    await page.evaluate(() => window.__input.onSearch('http://example.org/video.mp4'))

    titles = await page.evaluate(() => window.__titles())

    assert.ok(titles.indexOf('Своя HTTPS-ссылка') > -1, 'HTTP must be refused and catalog stays')
    ok('non-HTTPS direct link is refused')

    await page.evaluate(() => window.__input.onSearch('https://example.org/video.mp4'))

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

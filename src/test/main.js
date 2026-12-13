/**
 * TVSMART Test - plugin for Lampa
 *
 * Purpose: verify that a Lampa installation can load an external plugin,
 * render a remote-friendly menu, play real MP4 and HLS video through the
 * native Lampa player and collect honest diagnostics.
 *
 * This module is bundled into /test.js by tools/build.js.
 * It must stay ES5 (var/function only) - see tests/es5-check.js.
 */
'use strict'

var VERSION = '1.0.0'
var LOG = '[TVSMART Test]'
var PREFIX = 'tvsmart_test_'
var ALREADY_READY = !!(typeof window !== 'undefined' && window.tvsmart_test_ready)

var MEDIA = {
  mp4: {
    url: 'https://archive.org/download/Caminandes1LlamaDrama/01_llama_drama_1080p.mp4',
    title: 'Caminandes: Llama Drama - тест MP4',
    format: 'mp4',
    note: 'archive.org, 1080p, Blender Foundation (CC BY 3.0)'
  },
  hls: {
    url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    title: 'Big Buck Bunny - тест HLS',
    format: 'hls',
    note: 'Mux public HLS test stream, Big Buck Bunny (CC BY 3.0)'
  },
  film: {
    url: 'https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4',
    title: 'Elephants Dream (2006)',
    format: 'mp4',
    note: 'Открытый фильм, Orange / Blender Foundation, CC BY 3.0'
  }
}

var CHECK_TARGETS = [
  { id: 'mp4', title: 'MP4 (1080p, archive.org)', url: MEDIA.mp4.url, kind: 'mp4' },
  { id: 'hls', title: 'HLS (Mux)', url: MEDIA.hls.url, kind: 'hls' },
  { id: 'film', title: 'Открытый фильм (archive.org)', url: MEDIA.film.url, kind: 'mp4' }
]

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

function log() {
  try {
    var args = Array.prototype.slice.call(arguments)
    args.unshift(LOG)
    console.log.apply(console, args)
  }
  catch (e) { /* ignore */ }
}

function esc(value) {
  if (value === null || typeof value === 'undefined' || value === '') return ''

  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function text(value) {
  if (value === null || typeof value === 'undefined' || value === '') return 'Нет данных'
  return String(value)
}

function now() {
  return (window.performance && window.performance.now) ? window.performance.now() : Date.now()
}

function storageGet(key, fallback) {
  try {
    var value = Lampa.Storage.get(PREFIX + key, fallback)
    return (typeof value === 'undefined' || value === null) ? fallback : value
  }
  catch (e) {
    return fallback
  }
}

function storageSet(key, value) {
  try {
    Lampa.Storage.set(PREFIX + key, value)
  }
  catch (e) {
    log('storage write failed', e)
  }
}

function apiReady() {
  return !!(window.Lampa && Lampa.Storage && Lampa.Player && Lampa.Player.play && Lampa.Select && Lampa.Modal)
}

/* ------------------------------------------------------------------ */
/* Diagnostics storage                                                */
/* ------------------------------------------------------------------ */

function diagPush(type, message) {
  var list = storageGet('diag', [])
  if (!list || typeof list.length === 'undefined') list = []

  list.push({ t: new Date().toISOString(), y: String(type), m: String(message).slice(0, 500) })

  while (list.length > 40) list.shift()

  storageSet('diag', list)
}

function diagClear() {
  storageSet('diag', [])
  storageSet('last_error', '')
  storageSet('timing', '')
  storageSet('checks', '')
  log('diagnostics cleared')
}

function setLastError(message) {
  storageSet('last_error', { t: new Date().toISOString(), m: String(message).slice(0, 500) })
  diagPush('error', message)
}

/* ------------------------------------------------------------------ */
/* Playback observation                                               */
/* ------------------------------------------------------------------ */

var watch = null

function stopWatching() {
  if (!watch) return

  try {
    Lampa.PlayerVideo.listener.remove('timeupdate', watch.onTime)
    Lampa.PlayerVideo.listener.remove('canplay', watch.onCanPlay)
    Lampa.PlayerVideo.listener.remove('error', watch.onError)
  }
  catch (e) { /* ignore */ }

  watch = null
}

function startWatching(url, sourceId) {
  stopWatching()

  var started = now()
  var done = false

  watch = {
    url: url,
    sourceId: sourceId || '',
    onTime: function (event) {
      if (done) return
      if (!event || !event.current || event.current < 0.3) return

      done = true

      var ms = Math.round(now() - started)

      storageSet('timing', {
        url: url,
        source: sourceId || '',
        ms: ms,
        at: new Date().toISOString()
      })

      diagPush('play', 'playback started in ' + ms + ' ms (' + (sourceId || 'test') + ')')
    },
    onCanPlay: function () {
      diagPush('player', 'canplay')
    },
    onError: function (event) {
      var message = event && event.error ? String(event.error) : 'Неизвестная ошибка плеера'
      setLastError(message)
    }
  }

  try {
    Lampa.PlayerVideo.listener.follow('timeupdate', watch.onTime)
    Lampa.PlayerVideo.listener.follow('canplay', watch.onCanPlay)
    Lampa.PlayerVideo.listener.follow('error', watch.onError)
  }
  catch (e) {
    log('cannot subscribe to PlayerVideo', e)
  }
}

/* ------------------------------------------------------------------ */
/* Playback                                                           */
/* ------------------------------------------------------------------ */

function playMedia(media, card) {
  if (!apiReady()) {
    Lampa.Noty.show('API Lampa недоступен: плеер не найден', { style: 'error', time: 5000 })
    return
  }

  if (!isEnabled()) {
    Lampa.Noty.show('TVSMART Test отключён в настройках', { style: 'error' })
    return
  }

  var data = {
    url: media.url,
    title: media.title
  }

  if (card && card.id) data.card = card

  diagPush('launch', media.title + ' -> ' + media.url)
  startWatching(media.url, media.id || 'test')

  try {
    Lampa.Player.play(data)
    Lampa.Noty.show('Запуск: ' + media.title, { time: 2500 })
  }
  catch (e) {
    setLastError('Ошибка запуска плеера: ' + (e && e.message ? e.message : e))
    Lampa.Noty.show('Не удалось открыть плеер', { style: 'error' })
  }
}

/* ------------------------------------------------------------------ */
/* Card information                                                   */
/* ------------------------------------------------------------------ */

var lastCard = null

function rememberCard(card) {
  if (card && typeof card === 'object') lastCard = card
  return lastCard
}

function activeCard() {
  if (lastCard) return lastCard

  try {
    var active = Lampa.Activity.active()
    if (!active) return null

    if (active.movie) return active.movie
    if (active.card) return active.card
    if (active.object && active.object.movie) return active.object.movie
    if (active.object && active.object.card) return active.object.card
  }
  catch (e) { /* ignore */ }

  return null
}

function cardYear(card) {
  var date = card.release_date || card.first_air_date || ''
  return date ? String(date).slice(0, 4) : ''
}

function cardType(card) {
  if (card.name || card.original_name || card.number_of_seasons) return 'Сериал (tv)'
  if (card.media_type) return String(card.media_type)
  return 'Фильм (movie)'
}

function tmdbId(card) {
  var source = String(card.source || 'tmdb')
  if (source === 'tmdb' || source === 'cub') return card.id
  return ''
}

function cardRows(card) {
  if (!card) {
    return [['Карточка фильма', 'Нет данных - откройте карточку фильма и запустите TVSMART Test из неё']]
  }

  return [
    ['Название', text(card.title || card.name)],
    ['Оригинальное название', text(card.original_title || card.original_name)],
    ['Год', text(cardYear(card))],
    ['ID карточки', text(card.id)],
    ['Тип', cardType(card)],
    ['Источник метаданных', text(card.source || 'tmdb')],
    ['IMDb ID', text(card.imdb_id)],
    ['TMDB ID', text(tmdbId(card))],
    ['Рейтинг', text(typeof card.vote_average === 'number' && card.vote_average > 0 ? card.vote_average.toFixed(1) : '')]
  ]
}

/* ------------------------------------------------------------------ */
/* Device information                                                 */
/* ------------------------------------------------------------------ */

function platformName() {
  try {
    if (Lampa.Platform && Lampa.Platform.get) return Lampa.Platform.get() || 'неизвестно'
  }
  catch (e) { /* ignore */ }
  return 'неизвестно'
}

function platformVersion() {
  try {
    if (Lampa.Platform && Lampa.Platform.version) return Lampa.Platform.version() || '-'
  }
  catch (e) { /* ignore */ }
  return '-'
}

function screenLabel() {
  try {
    if (Lampa.Platform && Lampa.Platform.screen) {
      if (Lampa.Platform.screen('tv')) return 'TV'
      return 'не TV'
    }
  }
  catch (e) { /* ignore */ }
  return '-'
}

function canPlay(mime) {
  try {
    var video = document.createElement('video')
    return video.canPlayType ? (video.canPlayType(mime) || 'нет') : 'нет'
  }
  catch (e) {
    return 'нет'
  }
}

function deviceRows() {
  return [
    ['Платформа Lampa', platformName()],
    ['Версия платформы', platformVersion()],
    ['Режим экрана', screenLabel()],
    ['Экран', (window.innerWidth || 0) + ' x ' + (window.innerHeight || 0)],
    ['Пиксельная плотность', String(window.devicePixelRatio || 1)],
    ['User-Agent', navigator.userAgent],
    ['MP4 (H.264/AAC)', canPlay('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')],
    ['HLS нативно', canPlay('application/vnd.apple.mpegurl')],
    ['MSE (hls.js)', window.MediaSource ? 'поддерживается' : 'нет'],
    ['Онлайн', navigator.onLine === false ? 'нет сети' : 'сеть есть']
  ]
}

/* ------------------------------------------------------------------ */
/* Source availability check                                          */
/* ------------------------------------------------------------------ */

function xhrCheck(target, callback) {
  var finished = false
  var started = now()

  function done(result) {
    if (finished) return
    finished = true
    result.ms = Math.round(now() - started)
    callback(result)
  }

  var xhr = new XMLHttpRequest()

  try {
    xhr.open('GET', target.url, true)
    xhr.timeout = 8000

    if (target.kind === 'hls') {
      xhr.setRequestHeader('Accept', 'application/vnd.apple.mpegurl, application/x-mpegURL, */*')
    }
    else {
      try { xhr.setRequestHeader('Range', 'bytes=0-1023') } catch (e) { /* ignore */ }
      xhr.responseType = 'arraybuffer'
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return

      if (xhr.status >= 200 && xhr.status < 400) {
        var ok = true
        var detail = 'HTTP ' + xhr.status

        if (target.kind === 'hls' && xhr.responseText) {
          ok = xhr.responseText.indexOf('#EXTM3U') === 0
          detail += ok ? ', манифест HLS корректен' : ', ответ не похож на HLS-манифест'
        }
        else if (target.kind === 'mp4' && xhr.response && typeof Uint8Array !== 'undefined') {
          var bytes = new Uint8Array(xhr.response.slice(0, 12))
          var brand = String.fromCharCode(bytes[4] || 0, bytes[5] || 0, bytes[6] || 0, bytes[7] || 0)
          ok = brand === 'ftyp'
          detail += ok ? ', контейнер MP4 (ftyp)' : ', нет сигнатуры MP4'
        }

        done({ ok: ok, label: ok ? 'доступно' : 'ответ не является видео', detail: detail })
      }
      else if (xhr.status === 0) {
        done({
          ok: false,
          unknown: true,
          label: 'не проверено (CORS)',
          detail: 'Браузер скрыл ответ. Видео может воспроизводиться в плеере - нажмите «Запустить».'
        })
      }
      else {
        done({ ok: false, label: 'HTTP ' + xhr.status, detail: 'Сервер ответил кодом ' + xhr.status })
      }
    }

    xhr.onerror = function () {
      done({
        ok: false,
        unknown: true,
        label: 'не проверено (сеть/CORS)',
        detail: 'Сетевой запрос из браузера заблокирован. Проверьте запуск кнопкой.'
      })
    }

    xhr.ontimeout = function () {
      done({ ok: false, label: 'таймаут', detail: 'Ответ не получен за 8 секунд' })
    }

    xhr.send()
  }
  catch (e) {
    done({ ok: false, label: 'ошибка', detail: String(e && e.message ? e.message : e) })
  }
}

function checkSources(callback) {
  var results = []
  var index = 0

  function next() {
    if (index >= CHECK_TARGETS.length) {
      storageSet('checks', { at: new Date().toISOString(), results: results })
      callback(results)
      return
    }

    var target = CHECK_TARGETS[index++]

    xhrCheck(target, function (result) {
      results.push({ id: target.id, title: target.title, label: result.label, detail: result.detail, ms: result.ms, ok: result.ok })
      next()
    })
  }

  next()
}

/* ------------------------------------------------------------------ */
/* UI                                                                 */
/* ------------------------------------------------------------------ */

function rowsHtml(rows) {
  var html = '<div class="tvsmart-info">'

  for (var i = 0; i < rows.length; i++) {
    html += '<div class="tvsmart-info__row">' +
      '<div class="tvsmart-info__key">' + esc(rows[i][0]) + '</div>' +
      '<div class="tvsmart-info__value">' + esc(rows[i][1]) + '</div>' +
      '</div>'
  }

  html += '</div>'

  return html
}

function closeModal() {
  try { Lampa.Modal.close() } catch (e) { /* ignore */ }
  try { Lampa.Controller.toggle('content') } catch (e) { /* ignore */ }
}

function openInfo(title, rows, extraButtons) {
  var buttons = [{ name: 'Закрыть', onSelect: function () { closeModal() } }]

  if (extraButtons) buttons = extraButtons.concat(buttons)

  Lampa.Modal.open({
    title: title,
    html: $(rowsHtml(rows)),
    size: 'medium',
    mask: true,
    buttons: buttons,
    onBack: function () { closeModal() }
  })
}

function timingRows() {
  var timing = storageGet('timing', null)
  var lastError = storageGet('last_error', null)
  var checks = storageGet('checks', null)
  var diag = storageGet('diag', [])
  var rows = []

  rows.push(['Версия плагина', VERSION])
  rows.push(['Версия Lampa', (Lampa.Manifest && Lampa.Manifest.app_version) ? Lampa.Manifest.app_version : 'Нет данных'])
  rows.push(['Цифровая версия Lampa', (Lampa.Manifest && Lampa.Manifest.app_digital) ? String(Lampa.Manifest.app_digital) : 'Нет данных'])
  rows.push(['Платформа', platformName()])
  rows.push(['API Lampa', apiReady() ? 'доступен' : 'НЕДОСТУПЕН'])
  rows.push(['Плеер', (Lampa.Player && typeof Lampa.Player.play === 'function') ? 'доступен' : 'НЕДОСТУПЕН'])
  rows.push(['PlayerVideo', (window.Lampa && Lampa.PlayerVideo) ? 'доступен' : 'НЕДОСТУПЕН'])

  if (timing) {
    rows.push(['Последний запуск', timing.url])
    rows.push(['Старт воспроизведения', timing.ms + ' мс'])
    rows.push(['Время замера', timing.at])
  }
  else {
    rows.push(['Старт воспроизведения', 'Нет данных - видео ещё не запускалось'])
  }

  if (checks && checks.results) {
    for (var i = 0; i < checks.results.length; i++) {
      rows.push(['Источник: ' + checks.results[i].title, checks.results[i].label + ' (' + checks.results[i].ms + ' мс)'])
    }
    rows.push(['Проверка выполнена', checks.at])
  }
  else {
    rows.push(['Тестовые источники', 'Нет данных - выполните проверку доступности'])
  }

  rows.push(['Последняя ошибка', lastError ? (lastError.m + ' (' + lastError.t + ')') : 'Нет данных'])

  if (diag && diag.length) {
    rows.push(['Событий в журнале', String(diag.length)])
    rows.push(['Последнее событие', diag[diag.length - 1].y + ': ' + diag[diag.length - 1].m])
  }
  else {
    rows.push(['Журнал', 'пуст'])
  }

  return rows
}

function showDiagnostics() {
  openInfo('Диагностика TVSMART Test', timingRows(), [
    {
      name: 'Проверить источники',
      onSelect: function () {
        closeModal()
        runAvailability()
      }
    },
    {
      name: 'Очистить',
      onSelect: function () {
        diagClear()
        closeModal()
        Lampa.Noty.show('Диагностика TVSMART Test очищена')
      }
    }
  ])
}

function runAvailability() {
  if (!apiReady()) {
    Lampa.Noty.show('API Lampa недоступен', { style: 'error' })
    return
  }

  Lampa.Noty.show('Проверяю тестовые источники...', { time: 2000 })

  checkSources(function (results) {
    var rows = []

    for (var i = 0; i < results.length; i++) {
      rows.push([results[i].title, results[i].label + ' · ' + results[i].ms + ' мс'])
      rows.push(['Подробности', results[i].detail])
    }

    rows.push(['Примечание', 'Проверка HTTP не заменяет запуск видео. Используйте кнопки запуска.'])

    openInfo('Проверка источников', rows)
  })
}

function showAbout() {
  var rows = [
    ['Плагин', 'TVSMART Test'],
    ['Версия', VERSION],
    ['Назначение', 'Проверка установки и воспроизведения в Lampa'],
    ['Страница', 'https://luxx777-collab.github.io/tvsmart/'],
    ['Репозиторий', 'https://github.com/luxx777-collab/tvsmart'],
    ['Лицензия кода', 'MIT'],
    ['Тестовые видео', 'Big Buck Bunny, Elephants Dream (Blender Foundation, CC BY 3.0)'],
    ['Управление', 'Стрелки - навигация, OK - выбор, Назад - выход']
  ]

  openInfo('О плагине TVSMART Test', rows)
}

function showMenu(card) {
  if (!apiReady()) {
    Lampa.Noty.show('Lampa API не загружен, повторите позже', { style: 'error' })
    return
  }

  rememberCard(card)

  if (!isEnabled()) {
    Lampa.Noty.show('TVSMART Test отключён в настройках: Настройки -> TVSMART Test')
    return
  }

  var items = [
    { title: 'Запустить тестовое видео MP4', subtitle: 'W3C / Big Buck Bunny', action: 'mp4' },
    { title: 'Запустить тестовое видео HLS', subtitle: 'Mux HLS, несколько качеств', action: 'hls' },
    { title: 'Смотреть открытый фильм', subtitle: 'Elephants Dream, CC BY 3.0', action: 'film' },
    { title: 'Проверить доступность источников', action: 'check' },
    { title: 'Информация о фильме', subtitle: card ? (card.title || card.name || '') : 'карточка не выбрана', action: 'movie' },
    { title: 'Информация об устройстве', action: 'device' },
    { title: 'Диагностика', action: 'diag' },
    { title: 'О плагине', action: 'about' },
    { title: 'Закрыть', action: 'close' }
  ]

  Lampa.Select.show({
    title: 'TVSMART Test',
    items: items,
    onSelect: function (item) {
      try {
        if (item.action === 'mp4') playMedia(MEDIA.mp4, card)
        if (item.action === 'hls') playMedia(MEDIA.hls, card)
        if (item.action === 'film') playMedia(MEDIA.film, card)
        if (item.action === 'check') runAvailability()
        if (item.action === 'movie') openInfo('Информация о фильме', cardRows(activeCard()))
        if (item.action === 'device') openInfo('Информация об устройстве', deviceRows())
        if (item.action === 'diag') showDiagnostics()
        if (item.action === 'about') showAbout()
        if (item.action === 'close') Lampa.Controller.toggle('content')
      }
      catch (e) {
        setLastError(e && e.message ? e.message : e)
        Lampa.Noty.show('Ошибка TVSMART Test: ' + (e && e.message ? e.message : e), { style: 'error' })
      }
    },
    onBack: function () {
      try { Lampa.Controller.toggle('content') } catch (e) { /* ignore */ }
    }
  })
}

/* ------------------------------------------------------------------ */
/* Settings                                                           */
/* ------------------------------------------------------------------ */

function isEnabled() {
  try {
    return Lampa.Storage.field('tvsmart_test_enabled') !== false
  }
  catch (e) {
    return true
  }
}

function addSettings() {
  try {
    Lampa.SettingsApi.addComponent({
      component: 'tvsmart_test',
      name: 'TVSMART Test',
      icon: '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M12 2l2.4 5.2 5.6.7-4.1 3.9 1 5.6L12 14.8 7.1 17.4l1-5.6L4 7.9l5.6-.7z"/></svg>'
    })

    Lampa.SettingsApi.addParam({
      component: 'tvsmart_test',
      param: { name: 'tvsmart_test_enabled', type: 'trigger', default: true },
      field: { name: 'Включить TVSMART Test', description: 'Кнопки и меню плагина будут доступны в интерфейсе Lampa' },
      onChange: function (value) {
        storageSet('enabled', value)
        Lampa.Noty.show('TVSMART Test: ' + (value ? 'включён' : 'выключен'))
        updateVisibleEntryPoints()
      }
    })

    Lampa.SettingsApi.addParam({
      component: 'tvsmart_test',
      param: { name: 'tvsmart_test_menu', type: 'button', default: '' },
      field: { name: 'Открыть меню TVSMART Test' },
      onChange: function () {
        showMenu(activeCard())
      }
    })

    Lampa.SettingsApi.addParam({
      component: 'tvsmart_test',
      param: { name: 'tvsmart_test_sources', type: 'button', default: '' },
      field: { name: 'Проверить доступность тестовых источников' },
      onChange: function () {
        runAvailability()
      }
    })

    Lampa.SettingsApi.addParam({
      component: 'tvsmart_test',
      param: { name: 'tvsmart_test_clear', type: 'button', default: '' },
      field: { name: 'Очистить локальную диагностику' },
      onChange: function () {
        diagClear()
        Lampa.Noty.show('Диагностика TVSMART Test очищена')
      }
    })

    Lampa.SettingsApi.addParam({
      component: 'tvsmart_test',
      param: { name: 'tvsmart_test_version', type: 'static', default: '' },
      field: { name: 'Версия плагина: ' + VERSION },
      onRender: function (item) {
        item.addClass('tvsmart-settings-version')
      }
    })
  }
  catch (e) {
    log('settings registration failed', e)
  }
}

/* ------------------------------------------------------------------ */
/* Entry points                                                       */
/* ------------------------------------------------------------------ */

var entry = { menu: null, button: null }

function tvsmartIcon() {
  return '<svg viewBox="0 0 24 24" width="24" height="24">' +
    '<path fill="currentColor" d="M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zm1 2v8h16V8H4zm6 1.5l5 2.5-5 2.5v-5z"/>' +
    '</svg>'
}

function addMenuItem() {
  try {
    var list = $('.menu .menu__list').eq(0)
    if (!list.length) return
    if (list.find('[data-tvsmart-test]').length) return

    var item = $('<li class="menu__item selector" data-tvsmart-test="1">' +
      '<div class="menu__ico">' + tvsmartIcon() + '</div>' +
      '<div class="menu__text">TVSMART Test</div>' +
      '</li>')

    item.on('hover:enter', function () {
      showMenu(activeCard())
    })

    list.append(item)
    entry.menu = item
  }
  catch (e) {
    log('menu item failed', e)
  }
}

function addFullButton(event) {
  try {
    if (!event || !event.data || !event.data.movie) return
    if (!event.object || !event.object.activity) return

    var card = event.data.movie
    var render = event.object.activity.render()

    if (!render || !render.find) return
    if (render.find('[data-tvsmart-test-button]').length) return

    var button = $('<div class="full-start__button selector tvsmart-card-button" data-tvsmart-test-button="1">' +
      tvsmartIcon().replace('width="24" height="24"', 'width="21" height="21"') +
      '<span>TVSMART Test</span>' +
      '</div>')

    button.on('hover:enter', function (e) {
      if (e && e.stopPropagation) e.stopPropagation()
      showMenu(card)
    })

    var container = render.find('.full-start-new__buttons')

    if (container.length) container.append(button)
    else render.find('.view--torrent').after(button)

    entry.button = button
  }
  catch (e) {
    log('full button failed', e)
  }
}

function updateVisibleEntryPoints() {
  var enabled = isEnabled()

  try {
    if (entry.menu) entry.menu.toggleClass('hide', !enabled)
    if (entry.button) entry.button.toggleClass('hide', !enabled)
  }
  catch (e) { /* ignore */ }
}

function registerManifest() {
  try {
    Lampa.Manifest.plugins = {
      type: 'video',
      version: VERSION,
      name: 'TVSMART Test',
      description: 'Проверка установки и воспроизведения',
      component: 'tvsmart_test',
      onContextMenu: function () {
        return { title: 'TVSMART Test', name: 'TVSMART Test', description: 'Проверка установки и воспроизведения' }
      },
      onContextLaunch: function (card) {
        showMenu(card)
      },
      onContextLauch: function (card) {
        showMenu(card)
      }
    }
  }
  catch (e) {
    log('manifest registration failed', e)
  }
}

function addCss() {
  try {
    if ($('#tvsmart-test-css').length) return

    var css = '<style id="tvsmart-test-css">' +
      '.tvsmart-card-button { color: #fff; }' +
      '.tvsmart-card-button svg { margin-right: 0.4em; vertical-align: middle; }' +
      '.tvsmart-info { font-size: 1.05em; line-height: 1.45; }' +
      '.tvsmart-info__row { display: flex; padding: 0.45em 0; border-bottom: 1px solid rgba(255,255,255,0.07); }' +
      '.tvsmart-info__key { flex: 0 0 42%; color: #A7ABB4; padding-right: 1em; }' +
      '.tvsmart-info__value { flex: 1 1 auto; color: #fff; word-break: break-word; }' +
      '@media (max-width: 600px) { .tvsmart-info__row { display: block; } .tvsmart-info__key { padding-bottom: 0.2em; } }' +
      '</style>'

    $('body').append(css)
  }
  catch (e) {
    log('css failed', e)
  }
}

/* ------------------------------------------------------------------ */
/* Init                                                               */
/* ------------------------------------------------------------------ */

function firstRunNotice() {
  if (storageGet('hello', '')) return

  storageSet('hello', new Date().toISOString())

  try {
    Lampa.Noty.show('TVSMART Test успешно подключён', { time: 5000 })
  }
  catch (e) { /* ignore */ }
}

function onPlayerStart(data) {
  try {
    if (data && data.url) diagPush('player', 'player start: ' + data.url)
  }
  catch (e) { /* ignore */ }
}

function onPlayerDestroy() {
  stopWatching()
}

function onFull(event) {
  if (event && event.type === 'complite') addFullButton(event)
}

function init() {
  if (window.tvsmart_test_ready) return

  addCss()
  addSettings()
  registerManifest()
  addMenuItem()
  updateVisibleEntryPoints()

  try {
    Lampa.Listener.follow('full', onFull)
    Lampa.Player.listener.follow('start', onPlayerStart)
    Lampa.Player.listener.follow('destroy', onPlayerDestroy)
  }
  catch (e) {
    log('listeners failed', e)
  }

  window.tvsmart_test_ready = true

  firstRunNotice()

  log('initialized v' + VERSION + ', app ' + (Lampa.Manifest ? Lampa.Manifest.app_version : '?'))

  if (window.tvsmart_test_loading) window.tvsmart_test_loading = false
}

function boot() {
  if (ALREADY_READY) return

  if (!window.Lampa) {
    log('window.Lampa is not available, plugin will not start')
    return
  }

  if (window.appready) init()
  else {
    Lampa.Listener.follow('app', function (event) {
      if (event && event.type === 'ready') init()
    })
  }
}

boot()

module.exports = {
  version: VERSION,
  showMenu: showMenu,
  diagnostics: timingRows,
  checkSources: checkSources,
  isEnabled: isEnabled
}

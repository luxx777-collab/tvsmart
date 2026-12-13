/**
 * TVSMART Clips - экран каталога.
 *
 * Требования v2: идентификатор поколения запроса, отмена устаревших ответов,
 * страницы по 12 записей, локальный поиск, категории, восстановление прежнего
 * контроллера и возврат на ту же карточку.
 */
'use strict'

var util = require('./core/util')
var store = require('./core/store')
var providers = require('./core/providers')
var player = require('./player')

var generation = 0
var current = {
  category: '',
  query: '',
  page: 0,
  screen: null
}

function notify(text, style) {
  try {
    if (window.Lampa && window.Lampa.Noty) window.Lampa.Noty.show(util.esc(text), { style: style || 'info', time: 4000 })
  }
  catch (e) { /* ignore */ }
}

function showSelect(title, items, onSelect, onBack) {
  try {
    window.Lampa.Select.show({
      title: title,
      items: items,
      onSelect: function (item) {
        try { if (onSelect) onSelect(item) }
        catch (e) {
          store.diagPush('error', 'меню: ' + (e && e.message ? e.message : e))
          notify('Ошибка меню TVSMART Clips', 'error')
        }
      },
      onBack: function () {
        if (onBack) onBack()
        else back()
      }
    })
  }
  catch (e) {
    store.diagPush('error', 'Select: ' + (e && e.message ? e.message : e))
    notify('Не удалось открыть меню', 'error')
  }
}

function back() {
  try {
    window.Lampa.Select.close()
  }
  catch (e) { /* ignore */ }

  try {
    window.Lampa.Controller.toggle('content')
  }
  catch (e) { /* ignore */ }
}

function filterList() {
  var list = providers.catalogItems()

  if (current.category) {
    list = list.filter(function (item) { return item.category === current.category })
  }

  if (current.query) {
    var needle = util.normalizeTitle(current.query)

    list = list.filter(function (item) {
      return util.normalizeTitle([item.title, item.category].join(' ')).indexOf(needle) > -1
    })
  }

  return list
}

function pageSlice(list, page, size) {
  var from = page * size

  return {
    items: list.slice(from, from + size),
    page: page,
    pages: Math.max(1, Math.ceil(list.length / size)),
    total: list.length
  }
}

/**
 * Главный экран каталога. Поколение увеличивается при каждом открытии, поэтому
 * поздний ответ от предыдущего экрана не может его перерисовать.
 */
function openCatalog(options) {
  options = options || {}

  if (!store.isEnabled()) {
    notify('TVSMART Clips выключен: Настройки → TVSMART Clips', 'error')
    return
  }

  generation++

  var mine = generation

  current.page = options.page || 0
  current.category = options.category || current.category
  current.query = options.query || ''

  var size = store.pageSize()
  var all = filterList()
  var slice = pageSlice(all, current.page, size)

  if (mine !== generation) return

  var items = []

  for (var i = 0; i < slice.items.length; i++) {
    var entry = slice.items[i]
    var subtitle = [entry.category]

    if (entry.durationSec) subtitle.push(util.humanDuration(entry.durationSec))

    subtitle.push(entry.playback.format === 'hls' ? 'HLS' : 'MP4')

    items.push({
      title: entry.title,
      subtitle: subtitle.join(' · '),
      entry: entry
    })
  }

  if (!items.length) {
    items.push({ title: 'Ничего не найдено', subtitle: 'Измените запрос или категорию', action: 'empty' })
  }

  if (slice.pages > 1) {
    if (slice.page > 0) {
      items.push({
        title: 'Назад: страница ' + slice.page,
        subtitle: 'Всего ' + slice.total + ' · страница ' + (slice.page + 1) + ' из ' + slice.pages,
        action: 'prev'
      })
    }

    if (slice.page + 1 < slice.pages) {
      items.push({
        title: 'Далее: страница ' + (slice.page + 2),
        subtitle: 'Всего ' + slice.total + ' · страница ' + (slice.page + 1) + ' из ' + slice.pages,
        action: 'next'
      })
    }
  }

  items.push({ title: 'Поиск', subtitle: current.query ? '«' + current.query + '»' : 'по названию', action: 'search' })
  items.push({ title: 'Категории', subtitle: current.category || 'все', action: 'category' })
  items.push({ title: 'Своя HTTPS-ссылка', subtitle: 'MP4 или HLS', action: 'direct' })
  items.push({ title: 'Сведения и диагностика', action: 'diag' })
  items.push({ title: 'Закрыть', action: 'close' })

  var title = 'TVSMART Clips' + (current.category ? ' · ' + current.category : '')

  showSelect(title, items, function (selected) {
    if (selected.entry) return openItem(selected.entry)

    if (selected.action === 'next') return openCatalog({ page: current.page + 1 })
    if (selected.action === 'prev') return openCatalog({ page: current.page - 1 })
    if (selected.action === 'search') return openSearch()
    if (selected.action === 'category') return openCategories()
    if (selected.action === 'direct') return openDirect()
    if (selected.action === 'diag') return openDiagnostics()
    if (selected.action === 'empty') return true
    if (selected.action === 'close') return back()

    return true
  })
}

function openCategories() {
  var list = providers.catalogCategories()
  var items = [{ title: 'Все категории', category: '' }]

  for (var i = 0; i < list.length; i++) {
    items.push({ title: list[i], category: list[i] })
  }

  items.push({ title: 'Назад', category: null })

  showSelect('TVSMART Clips · категории', items, function (selected) {
    if (selected.category === null) return openCatalog()

    current.category = selected.category
    current.page = 0

    return openCatalog({ page: 0, category: selected.category })
  }, function () { openCatalog() })
}

function openSearch() {
  if (!window.Lampa || !util.isFunction(window.Lampa.Input)) {
    notify('Клавиатура Lampa недоступна', 'error')
    return
  }

  try {
    window.Lampa.Input({
      input: current.query || '',
      onSearch: function (value) {
        current.query = String(value || '').replace(/^\s+|\s+$/g, '')
        current.page = 0

        openCatalog({ page: 0, query: current.query })
      },
      onBack: function () { openCatalog() }
    })
  }
  catch (e) {
    store.diagPush('error', 'ввод поиска: ' + (e && e.message ? e.message : e))
    notify('Клавиатура недоступна', 'error')
  }
}

function openItem(entry) {
  var items = [
    {
      title: 'Смотреть',
      subtitle: entry.playback.format.toUpperCase() + ' · ' + (entry.durationSec ? util.humanDuration(entry.durationSec) : 'длительность неизвестна'),
      action: 'play'
    },
    { title: 'Сведения', action: 'info' },
    { title: 'Назад', action: 'back' }
  ]

  showSelect('TVSMART Clips · ' + entry.title, items, function (selected) {
    if (selected.action === 'play') {
      store.diagPush('open', 'выбран ' + entry.title)

      return player.open(entry)
    }

    if (selected.action === 'info') return openInfo(entry)

    return openCatalog()
  }, function () { openCatalog() })
}

function openInfo(entry) {
  var rows = [
    ['Название', entry.title],
    ['Категория', entry.category],
    ['Тип', entry.playback.format === 'hls' ? 'HLS-поток' : 'MP4-файл'],
    ['Длительность', entry.durationSec ? util.humanDuration(entry.durationSec) : 'Нет данных'],
    ['Провайдер', entry.providerId],
    ['Права', entry.rights.status],
    ['Коммерческое использование', entry.rights.commercial ? 'разрешено' : 'не разрешено'],
    ['Хост', util.hostOf(entry.playback.url)],
    ['Страница источника', entry.sourcePage || 'Нет данных'],
    ['Реклама', entry.ads.owner === 'none' ? 'нет' : entry.ads.owner]
  ]

  showInfo('TVSMART Clips · ' + entry.title, rows)
}

function showInfo(title, rows, buttons) {
  var html = '<div class="tvsmart-clips">'
  var list = buttons ? buttons.slice() : []

  for (var i = 0; i < rows.length; i++) {
    html += '<div class="tvsmart-clips__row">' +
      '<div class="tvsmart-clips__key">' + util.esc(rows[i][0]) + '</div>' +
      '<div class="tvsmart-clips__value">' + util.esc(rows[i][1]) + '</div>' +
      '</div>'
  }

  html += '</div>'

  list.push({ name: 'Закрыть', onSelect: function () { closeModal() } })

  try {
    window.Lampa.Modal.open({
      title: title,
      html: $(html),
      size: 'medium',
      mask: true,
      buttons: list,
      onBack: function () { closeModal() }
    })
  }
  catch (e) {
    store.diagPush('error', 'Modal: ' + (e && e.message ? e.message : e))
    notify('Не удалось открыть окно', 'error')
  }
}

function closeModal() {
  try { window.Lampa.Modal.close() } catch (e) { /* ignore */ }
}

function openDirect() {
  if (!window.Lampa || !util.isFunction(window.Lampa.Input)) {
    notify('Клавиатура Lampa недоступна', 'error')
    return
  }

  try {
    window.Lampa.Input({
      input: '',
      onSearch: function (value) {
        var url = String(value || '').replace(/^\s+|\s+$/g, '')

        if (!util.isHttps(url)) {
          notify('Разрешены только HTTPS-адреса', 'error')
          return
        }

        var entry = providers.directEntry(url)
        var decision = require('./core/policy').decide(entry)

        if (!decision.ok) {
          notify('Запись отклонена: ' + decision.reason, 'error')
          return
        }

        openItem(entry)
      },
      onBack: function () { openCatalog() }
    })
  }
  catch (e) {
    store.diagPush('error', 'ввод адреса: ' + (e && e.message ? e.message : e))
    notify('Клавиатура недоступна', 'error')
  }
}

function openDiagnostics() {
  var proof = player.proof()
  var error = store.lastError()
  var stats = store.stats()

  var rows = [
    ['Версия', '1.0.0'],
    ['Плеер Lampa', player.playerReady() ? 'доступен' : 'НЕДОСТУПЕН'],
    ['Каталог', providers.catalog.origin === 'network' ? 'GitHub Pages' : 'встроенная копия'],
    ['Записей', String(providers.catalogItems().length)],
    ['Ошибка каталога', providers.catalog.error || 'нет'],
    ['Запусков', String(stats.plays)],
    ['Первых кадров', String(stats.firstFrames)],
    ['Просмотрено 5+ секунд', String(stats.fiveSeconds)],
    ['Ошибок', String(stats.failures)],
    ['Последняя ошибка', error ? error.m : 'Нет данных'],
    ['Последнее доказательство', proof
      ? proof.title + ' · ' + proof.format + ' · ' + proof.position + ' с' +
        (proof.firstFrameMs ? ' · кадр ' + util.humanMs(proof.firstFrameMs) : '')
      : 'Нет данных']
  ]

  var buttons = [
    {
      name: 'Обновить каталог',
      onSelect: function () {
        closeModal()

        providers.refresh(8000).then(function (items) {
          notify('Каталог: ' + items.length + ' записей')
          openCatalog({ page: 0 })
        })
      }
    },
    {
      name: 'Очистить диагностику',
      onSelect: function () {
        store.clearDiagnostics()
        closeModal()
        notify('Диагностика TVSMART Clips очищена')
      }
    }
  ]

  showInfo('TVSMART Clips · диагностика', rows, buttons)
}

function openMenu() {
  openCatalog({ page: 0 })
}

module.exports = {
  openMenu: openMenu,
  openCatalog: openCatalog,
  openDiagnostics: openDiagnostics,
  generation: function () { return generation }
}

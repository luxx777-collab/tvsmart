/**
 * TVSMART Online - user interface.
 *
 * The UI is built from Lampa primitives only (Select, Modal, Noty, SettingsApi,
 * full-card button). No Lampa styles are redefined: all our classes start with
 * "tvsmart-" and live inside our own containers.
 */
'use strict'

var util = require('./core/util')
var store = require('./core/store')
var http = require('./core/http')
var rank = require('./core/rank')
var player = require('./player')
var providers = require('./providers/index')

var VERSION = '1.1.0'

var entry = {
  menu: null,
  button: null
}

var resolved = {}

/* ------------------------------------------------------------------ */
/* Lampa primitives                                                    */
/* ------------------------------------------------------------------ */

function notify(message, style) {
  try {
    if (window.Lampa && window.Lampa.Noty) {
      window.Lampa.Noty.show(util.esc(message), { style: style || 'info', time: style === 'error' ? 6000 : 3500 })
    }
  }
  catch (e) { /* ignore */ }
}

function showSelect(title, items, onSelect, onBack) {
  try {
    window.Lampa.Select.show({
      title: title,
      items: items,
      onSelect: function (item) {
        try {
          if (onSelect) onSelect(item)
        }
        catch (e) {
          store.diagPush('error', 'меню: ' + (e && e.message ? e.message : e))
          notify('Ошибка меню: ' + (e && e.message ? e.message : e), 'error')
        }
      },
      onBack: function () {
        if (onBack) onBack()
      }
    })
  }
  catch (e) {
    store.diagPush('error', 'не удалось открыть меню: ' + (e && e.message ? e.message : e))
    notify('Не удалось открыть меню TVSMART', 'error')
  }
}

function rowsHtml(rows) {
  var html = '<div class="tvsmart">'

  for (var i = 0; i < rows.length; i++) {
    var key = rows[i][0]
    var value = rows[i][1]

    if (key === null) {
      html += '<div class="tvsmart-info__section">' + util.esc(value) + '</div>'
      continue
    }

    html += '<div class="tvsmart-info__row">' +
      '<div class="tvsmart-info__key">' + util.esc(key) + '</div>' +
      '<div class="tvsmart-info__value">' + util.esc(value) + '</div>' +
      '</div>'
  }

  html += '</div>'

  return html
}

function showInfo(title, rows, buttons) {
  var list = buttons ? buttons.slice() : []

  list.push({ name: 'Закрыть', onSelect: function () { closeModal() } })

  try {
    window.Lampa.Modal.open({
      title: title,
      html: $(rowsHtml(rows)),
      size: 'medium',
      mask: true,
      buttons: list,
      onBack: function () { closeModal() }
    })
  }
  catch (e) {
    store.diagPush('error', 'не удалось открыть окно: ' + (e && e.message ? e.message : e))
    notify('Не удалось открыть окно TVSMART', 'error')
  }
}

function closeModal() {
  try { window.Lampa.Modal.close() } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Card helpers                                                       */
/* ------------------------------------------------------------------ */

function cardTitle(card) {
  return (card && (card.title || card.name || card.original_title || card.original_name)) || 'фильм'
}

function cardKey(card) {
  return String(card && card.id ? card.id : '') + '|' + util.normalizeTitle(cardTitle(card))
}

function historyForCard(card) {
  var list = store.historyList()

  for (var i = 0; i < list.length; i++) {
    if (card && card.id && String(list[i].cardId) === String(card.id)) return list[i]
  }

  var wanted = util.normalizeTitle(cardTitle(card))

  for (var j = 0; j < list.length; j++) {
    if (wanted && util.normalizeTitle(list[j].title) === wanted) return list[j]
  }

  return null
}

function historyForItem(item) {
  return store.historyGet(item.provider, item.id)
}

function rankContext(item, card) {
  var history = card ? historyForCard(card) : historyForItem(item)
  var quality = store.preferredQuality()

  if (store.dataSaverEnabled() && (quality === 'best' || quality === 'auto')) quality = '480p'

  return {
    quality: quality,
    voice: store.preferredVoice(),
    lastStreamId: store.lastSuccessEnabled() && history ? history.streamId : '',
    lastUrl: store.lastSuccessEnabled() && history ? history.url : '',
    lastVoice: history && history.voice,
    stats: store.statsAll()
  }
}

function rankedStreams(streams, item, card) {
  return rank.rank(streams || [], rankContext(item, card))
}

function itemForStream(result, stream) {
  var sources = (result && result.sources) || []

  for (var i = 0; i < sources.length; i++) {
    if (sources[i].id === stream.itemId && sources[i].provider === stream.provider) return sources[i]
  }

  for (var j = 0; j < sources.length; j++) {
    if (sources[j].id === stream.itemId) return sources[j]
  }

  return {
    id: stream.itemId,
    provider: stream.provider,
    providerName: stream.providerName,
    title: stream.title || 'TVSMART',
    poster: stream.poster || '',
    runtime: 0,
    card: null
  }
}

function resolveCard(card, force) {
  var key = cardKey(card)

  if (!force && resolved[key]) return Promise.resolve(resolved[key])

  notify('TVSMART: ищу источники…')

  return providers.resolveCard(card).then(function (result) {
    resolved[key] = result

    return result
  })
}

function playStream(result, stream, card, options) {
  options = options || {}

  var item = itemForStream(result, stream)

  if (card) item.card = card

  return player.play(item, stream, {
    streams: result.streams,
    card: card,
    resume: options.resume !== false
  })
}

function playBest(result, card, options) {
  var item = { id: '', provider: '', title: cardTitle(card) }
  var streams = rankedStreams(result.streams, item, card)

  if (!streams.length) {
    showNoSources(card, result)
    return false
  }

  if (!store.autoSelectEnabled() && streams.length > 1) {
    showVariants(result.streams, card, 'TVSMART · выберите источник')
    return true
  }

  return playStream(result, streams[0], card, options)
}

/* ------------------------------------------------------------------ */
/* Card menu                                                          */
/* ------------------------------------------------------------------ */

function openCardMenu(card) {
  if (!store.isEnabled()) {
    notify('TVSMART отключён: Настройки → TVSMART', 'error')
    return
  }

  if (!player.playerReady()) {
    notify('Плеер Lampa ещё не загружен, повторите позже', 'error')
    return
  }

  var history = historyForCard(card)
  var title = 'TVSMART · ' + cardTitle(card)
  var items = []

  if (history) {
    items.push({
      title: 'Продолжить просмотр',
      subtitle: player.resumeLabel(history),
      action: 'continue'
    })
  }

  items.push({
    title: history ? 'Смотреть с начала' : 'Смотреть',
    subtitle: 'Лучший источник по рейтингу TVSMART',
    action: 'watch'
  })

  items.push({
    title: 'Выбрать источник',
    subtitle: 'Провайдеры и найденные потоки',
    action: 'sources'
  })

  items.push({
    title: 'Качество',
    subtitle: store.preferredQuality() === 'best' ? 'Лучшее доступное' : store.preferredQuality(),
    action: 'quality'
  })

  items.push({
    title: 'Озвучка',
    subtitle: store.preferredVoice() === 'original' ? 'Оригинал' : 'Любая доступная',
    action: 'voice'
  })

  items.push({
    title: 'Другие варианты',
    subtitle: 'Все потоки с оценкой TVSMART',
    action: 'variants'
  })

  items.push({
    title: 'Открытый каталог',
    subtitle: 'Фильмы Creative Commons',
    action: 'catalog'
  })

  items.push({ title: 'Прямая ссылка', action: 'direct' })
  items.push({ title: 'Настройки', action: 'settings' })
  items.push({ title: 'Диагностика', action: 'diag' })
  items.push({ title: 'Закрыть', action: 'close' })

  showSelect(title, items, function (item) {
    if (item.action === 'continue') return resolveCard(card).then(function (result) { playBest(result, card, { resume: true }) })
    if (item.action === 'watch') return resolveCard(card).then(function (result) { playBest(result, card, { resume: false }) })
    if (item.action === 'sources') return resolveCard(card).then(function (result) { showSources(result, card) })
    if (item.action === 'quality') return resolveCard(card).then(function (result) { showQuality(result, card) })
    if (item.action === 'voice') return resolveCard(card).then(function (result) { showVoice(result, card) })
    if (item.action === 'variants') return resolveCard(card).then(function (result) { showVariants(result.streams, card, 'TVSMART · варианты') })
    if (item.action === 'catalog') return openCatalog()
    if (item.action === 'direct') return openDirect()
    if (item.action === 'settings') return openQuickSettings()
    if (item.action === 'diag') return openDiagnostics()
    if (item.action === 'close') return true
    return true
  })
}

/* ------------------------------------------------------------------ */
/* Sources / quality / voice / variants                               */
/* ------------------------------------------------------------------ */

function providerName(id) {
  var provider = providers.byId(id)

  return provider ? provider.name : id
}

function showSources(result, card) {
  var items = []
  var list = providers.active()

  for (var i = 0; i < list.length; i++) {
    var provider = list[i]
    var count = 0
    var errors = []

    for (var j = 0; j < result.streams.length; j++) {
      if (result.streams[j].provider === provider.id) count++
    }

    for (var k = 0; k < result.attempts.length; k++) {
      if (result.attempts[k].provider === provider.id && !result.attempts[k].ok) errors.push(result.attempts[k].error)
    }

    items.push({
      title: provider.name,
      subtitle: count
        ? count + ' потоков · ' + provider.description
        : (errors.length ? 'не найдено: ' + errors[0] : 'не найдено'),
      providerId: provider.id
    })
  }

  items.push({ title: 'Все варианты', subtitle: 'Единый список по оценке', providerId: 'all' })
  items.push({ title: 'Назад', providerId: 'back' })

  showSelect('TVSMART · источники', items, function (item) {
    if (item.providerId === 'back') return true
    if (item.providerId === 'all') return showVariants(result.streams, card, 'TVSMART · все варианты')

    var filtered = []

    for (var i = 0; i < result.streams.length; i++) {
      if (result.streams[i].provider === item.providerId) filtered.push(result.streams[i])
    }

    if (!filtered.length) {
      notify('Провайдер «' + item.title + '» не вернул потоков', 'error')
      return false
    }

    return showVariants(filtered, card, 'TVSMART · ' + item.title)
  })
}

function qualityGroups(streams, item, card) {
  var sorted = rankedStreams(streams, item, card)
  var seen = {}
  var groups = []

  for (var i = 0; i < sorted.length; i++) {
    var label = sorted[i].quality || 'auto'

    if (seen[label]) continue

    seen[label] = true
    groups.push({
      label: label,
      rank: util.qualityRank(label),
      stream: sorted[i]
    })
  }

  groups.sort(function (a, b) {
    return b.rank - a.rank
  })

  return groups
}

function showQuality(result, card) {
  var groups = qualityGroups(result.streams, {}, card)
  var history = historyForCard(card)
  var items = []

  for (var i = 0; i < groups.length; i++) {
    items.push({
      title: util.qualityText(groups[i].label),
      subtitle: groups[i].stream.providerName + ' · ' + groups[i].stream.voice +
        (history && history.quality === groups[i].label ? ' · прошлый выбор' : ''),
      label: groups[i].label,
      stream: groups[i].stream
    })
  }

  if (!items.length) {
    notify('Нет доступных качеств', 'error')
    return
  }

  items.push({ title: 'Назад', label: 'back' })

  showSelect('TVSMART · качество', items, function (item) {
    if (item.label === 'back') return true

    return playStream(result, item.stream, card, { resume: true })
  })
}

function showVoice(result, card) {
  var seen = {}
  var items = []

  for (var i = 0; i < result.streams.length; i++) {
    var stream = result.streams[i]
    var name = stream.voice || 'Оригинал'

    if (seen[name]) continue

    seen[name] = true

    items.push({
      title: name,
      subtitle: (stream.original ? 'оригинальная дорожка' : 'перевод') + ' · ' + stream.providerName,
      voice: name
    })
  }

  if (!items.length) {
    notify('Озвучки не найдены', 'error')
    return
  }

  if (items.length === 1) {
    notify('Доступна одна озвучка: ' + items[0].title + '. Других вариантов у источников нет.')
    return
  }

  items.push({ title: 'Назад', voice: '' })

  showSelect('TVSMART · озвучка', items, function (item) {
    if (!item.voice) return true

    var filtered = []

    for (var i = 0; i < result.streams.length; i++) {
      if ((result.streams[i].voice || 'Оригинал') === item.voice) filtered.push(result.streams[i])
    }

    return showVariants(filtered, card, 'TVSMART · ' + item.voice)
  })
}

function showVariants(streams, card, title) {
  var sorted = rankedStreams(streams, {}, card)
  var items = []

  for (var i = 0; i < sorted.length; i++) {
    var stream = sorted[i]

    items.push({
      title: (stream.quality || 'auto') + ' · ' + (stream.providerName || providerName(stream.provider)),
      subtitle: (stream.voice || 'Оригинал') + ' · оценка ' + stream.rank.percent + '% · ' +
        (stream.probeMs ? util.humanMs(stream.probeMs) : 'скорость неизвестна') +
        (stream.ads ? ' · реклама' : ''),
      stream: stream
    })
  }

  if (!items.length) {
    notify('Нет доступных вариантов', 'error')
    return
  }

  items.push({ title: 'Назад', stream: null })

  showSelect(title || 'TVSMART · варианты', items, function (item) {
    if (!item.stream) return true

    return player.play(itemForStream({ sources: [] }, item.stream), item.stream, {
      streams: streams,
      card: card,
      resume: true
    })
  })
}

function showNoSources(card, result) {
  var rows = []

  rows.push([null, 'Что произошло'])
  rows.push(['Фильм', cardTitle(card)])
  rows.push(['Результат', result && result.error ? result.error : 'Источники не найдены'])
  rows.push([null, 'Попытки провайдеров'])

  var attempts = (result && result.attempts) || []

  if (!attempts.length) rows.push(['Провайдеры', 'Ни один провайдер не запускался'])

  for (var i = 0; i < attempts.length; i++) {
    var attempt = attempts[i]

    rows.push([
      attempt.name + ' · ' + attempt.phase,
      (attempt.ok ? 'найдено ' + attempt.found : 'ошибка: ' + (attempt.error || 'нет данных')) +
        ' · ' + util.humanMs(attempt.ms)
    ])
  }

  rows.push([null, 'Что можно сделать'])
  rows.push(['Открытый каталог', 'Открытые фильмы Creative Commons доступны в каталоге TVSMART'])
  rows.push(['Прямая ссылка', 'Если у вас есть собственный HTTPS-адрес MP4 или HLS'])
  rows.push(['Честно', 'TVSMART v1 не подключает пиратские источники и не подставляет фиктивные ссылки'])

  showInfo('TVSMART · источники не найдены', rows, [
    {
      name: 'Повторить',
      onSelect: function () {
        closeModal()
        resolveCard(card, true).then(function (fresh) { playBest(fresh, card, { resume: true }) })
      }
    },
    {
      name: 'Открытый каталог',
      onSelect: function () {
        closeModal()
        openCatalog()
      }
    },
    {
      name: 'Диагностика',
      onSelect: function () {
        closeModal()
        openDiagnostics()
      }
    }
  ])
}

/* ------------------------------------------------------------------ */
/* Open catalog                                                       */
/* ------------------------------------------------------------------ */

function openCatalog() {
  if (!store.isEnabled()) {
    notify('TVSMART отключён: Настройки → TVSMART', 'error')
    return
  }

  notify('TVSMART: обновляю каталог…')

  providers.refreshCatalog().then(function () {
    catalogMenu()
  })
}

function catalogMenu() {
  var list = providers.catalogList()
  var state = providers.catalogState()
  var items = []

  for (var i = 0; i < list.length; i++) {
    var item = list[i]
    var subtitle = []

    if (item.year) subtitle.push(item.year)
    if (item.runtime) subtitle.push(util.humanDuration(item.runtime))
    if (item.license) subtitle.push(item.license + ' / ' + item.author)

    var history = historyForItem(item)

    if (history) subtitle.push('продолжить с ' + util.hms(history.position))

    items.push({
      title: item.title,
      subtitle: subtitle.join(' · '),
      item: item
    })
  }

  items.push({
    title: 'Обновить каталог',
    subtitle: state.source === 'network'
      ? 'Источник: GitHub Pages · ' + state.count + ' фильмов'
      : 'Встроенная копия · ' + state.count + ' фильмов' + (state.error ? ' · ' + state.error : ''),
    action: 'refresh'
  })
  items.push({ title: 'Прямая ссылка', action: 'direct' })
  items.push({ title: 'Настройки', action: 'settings' })
  items.push({ title: 'Диагностика', action: 'diag' })
  items.push({ title: 'Закрыть', action: 'close' })

  showSelect('TVSMART · Открытый каталог', items, function (selected) {
    if (selected.item) return catalogItemMenu(selected.item)
    if (selected.action === 'refresh') return providers.refreshCatalog({ cache: false }).then(function () { catalogMenu() })
    if (selected.action === 'direct') return openDirect()
    if (selected.action === 'settings') return openQuickSettings()
    if (selected.action === 'diag') return openDiagnostics()
    return true
  })
}

function catalogItemMenu(item) {
  var history = historyForItem(item)
  var items = []

  if (history) {
    items.push({ title: 'Продолжить просмотр', subtitle: player.resumeLabel(history), action: 'continue' })
  }

  items.push({ title: history ? 'Смотреть с начала' : 'Смотреть', subtitle: 'Лучший источник', action: 'watch' })
  items.push({ title: 'Качество', action: 'quality' })
  items.push({ title: 'Информация', subtitle: item.license || 'лицензия не указана', action: 'info' })
  items.push({ title: 'Другие варианты', action: 'variants' })
  items.push({ title: 'Назад', action: 'back' })

  showSelect('TVSMART · ' + item.title, items, function (selected) {
    if (selected.action === 'info') return showCatalogInfo(item)
    if (selected.action === 'back') return catalogMenu()

    notify('TVSMART: готовлю поток…')

    providers.resolveItem(item).then(function (result) {
      if (!result.streams.length) {
        showInfo('TVSMART · источник недоступен', [
          ['Фильм', item.title],
          ['Причина', result.error || 'Провайдер не вернул потоков'],
          ['Совет', 'Проверьте сеть и повторите. Каталог хранится на GitHub Pages.']
        ])
        return
      }

      if (selected.action === 'quality') {
        var groups = qualityGroups(result.streams, item, null)
        var list = []

        for (var i = 0; i < groups.length; i++) {
          list.push({
            title: util.qualityText(groups[i].label),
            subtitle: groups[i].stream.providerName + ' · ' + groups[i].stream.voice,
            stream: groups[i].stream
          })
        }

        list.push({ title: 'Назад', stream: null })

        showSelect('TVSMART · качество', list, function (choice) {
          if (!choice.stream) return true

          return player.play(item, choice.stream, { streams: result.streams, card: null, resume: true })
        })

        return
      }

      if (selected.action === 'variants') {
        var sorted = rankedStreams(result.streams, item, null)
        var variants = []

        for (var j = 0; j < sorted.length; j++) {
          variants.push({
            title: (sorted[j].quality || 'auto') + ' · ' + sorted[j].providerName,
            subtitle: sorted[j].voice + ' · оценка ' + sorted[j].rank.percent + '%',
            stream: sorted[j]
          })
        }

        variants.push({ title: 'Назад', stream: null })

        showSelect('TVSMART · варианты', variants, function (choice) {
          if (!choice.stream) return true

          return player.play(item, choice.stream, { streams: result.streams, card: null, resume: true })
        })

        return
      }

      var best = rankedStreams(result.streams, item, null)[0]

      player.play(item, best, {
        streams: result.streams,
        card: null,
        resume: selected.action === 'continue'
      })
    })
  })
}

function showCatalogInfo(item) {
  var rows = [
    ['Название', item.title],
    ['Оригинальное название', item.original_title || item.title],
    ['Год', item.year || 'Нет данных'],
    ['Длительность', item.runtime ? util.humanDuration(item.runtime) : 'Нет данных'],
    ['Автор', item.author || 'Нет данных'],
    ['Лицензия', item.license ? item.license + ' · ' + item.licenseUrl : 'Нет данных'],
    ['Страница источника', item.sourceUrl || 'Нет данных'],
    ['Жанры', item.genres && item.genres.length ? item.genres.join(', ') : 'Нет данных'],
    ['Описание', item.description || 'Нет данных'],
    ['Потоки', String((item.streams || []).length)]
  ]

  showInfo('TVSMART · ' + item.title, rows)
}

/* ------------------------------------------------------------------ */
/* Direct URL                                                         */
/* ------------------------------------------------------------------ */

function openDirect() {
  var current = store.directUrl()

  if (current) directMenu(current)
  else editDirect(current)
}

function editDirect(current) {
  if (!window.Lampa || !util.isFunction(window.Lampa.Input)) {
    notify('Введите адрес в Настройки → TVSMART → Прямая ссылка', 'error')
    return
  }

  try {
    window.Lampa.Input({
      input: current || '',
      onSearch: function (value) {
        var url = String(value || '').replace(/^\s+|\s+$/g, '')

        store.setField(store.SETTINGS.direct, url)

        if (!url) notify('Адрес не сохранён: пустая строка')
        else directMenu(url)
      },
      onBack: function () {
        openDirect()
      }
    })
  }
  catch (e) {
    store.diagPush('error', 'ввод адреса: ' + (e && e.message ? e.message : e))
    notify('Клавиатура недоступна. Откройте Настройки → TVSMART → Прямая ссылка', 'error')
  }
}

function directItem(url) {
  return providers.direct.itemFromUrl(url)
}

function directMenu(url) {
  var https = util.isHttps(url)
  var items = [
    {
      title: 'Смотреть',
      subtitle: https ? util.hostOf(url) : 'Адрес не HTTPS — воспроизведение заблокировано',
      action: 'watch'
    },
    { title: 'Проверить доступность', subtitle: 'HTTP-статус, контейнер, качества', action: 'check' },
    { title: 'Изменить адрес', action: 'edit' },
    { title: 'Настройки', action: 'settings' },
    { title: 'Закрыть', action: 'close' }
  ]

  showSelect('TVSMART · прямая ссылка', items, function (selected) {
    if (selected.action === 'edit') return editDirect(url)
    if (selected.action === 'settings') return openQuickSettings()
    if (selected.action === 'check') return directCheck(url)

    if (!https) {
      notify('Разрешены только HTTPS-адреса', 'error')
      return false
    }

    notify('TVSMART: проверяю адрес…')

    providers.direct.getStreams(directItem(url)).then(function (streams) {
      if (!streams.length) {
        notify('По адресу не найдено потоков', 'error')
        return
      }

      var item = directItem(url)
      var sorted = rankedStreams(streams, item, null)

      player.play(item, sorted[0], { streams: streams, resume: false })
    }).catch(function (error) {
      showInfo('TVSMART · адрес недоступен', [
        ['Адрес', url],
        ['Ошибка', error.message || String(error)],
        ['Совет', 'Проверьте, что ссылка открывается в браузере и отдаёт video/mp4 или m3u8']
      ])
    })
  })
}

function directCheck(url) {
  if (!util.isHttps(url)) {
    notify('Проверка возможна только для HTTPS-адресов', 'error')
    return
  }

  notify('TVSMART: проверяю адрес…')

  providers.direct.getStreams(directItem(url)).then(function (streams) {
    var rows = [
      ['Адрес', url],
      ['Хост', util.hostOf(url)],
      ['HTTPS', 'да']
    ]

    for (var i = 0; i < streams.length; i++) {
      var stream = streams[i]

      rows.push(['Поток ' + (i + 1), stream.quality + ' · ' + stream.type + ' · ' + (stream.verified ? 'проверен' : 'не проверен (CORS)')])
      rows.push(['  HTTP', String(stream.probeMs || 0) + ' мс · ' + (stream.contentType || 'тип не раскрыт')])
      rows.push(['  Примечание', stream.note || 'Нет данных'])
    }

    showInfo('TVSMART · проверка адреса', rows)
  }).catch(function (error) {
    showInfo('TVSMART · проверка адреса', [
      ['Адрес', url],
      ['Ошибка', error.message || String(error)],
      ['Совет', 'MP4 обычно воспроизводится без CORS, HLS требует CORS на манифест и сегменты']
    ])
  })
}

/* ------------------------------------------------------------------ */
/* Quick settings                                                     */
/* ------------------------------------------------------------------ */

function boolText(value) {
  return value ? 'Включено' : 'Выключено'
}

function labelForQuality(value) {
  if (value === 'best') return 'Лучшее доступное'
  if (value === 'auto') return 'Авто'
  return util.qualityText(value)
}

function openQuickSettings() {
  var items = [
    {
      title: 'Плагин включён',
      subtitle: boolText(store.isEnabled()),
      action: 'enabled'
    },
    {
      title: 'Автоматический выбор источника',
      subtitle: boolText(store.autoSelectEnabled()),
      action: 'auto'
    },
    {
      title: 'Сохранять прогресс',
      subtitle: boolText(store.saveProgressEnabled()),
      action: 'progress'
    },
    {
      title: 'Продолжать автоматически',
      subtitle: boolText(store.autoContinueEnabled()),
      action: 'autocontinue'
    },
    {
      title: 'Экономия трафика',
      subtitle: boolText(store.dataSaverEnabled()),
      action: 'saver'
    },
    {
      title: 'Кнопка на карточке фильма',
      subtitle: boolText(store.cardButtonEnabled()),
      action: 'card'
    },
    {
      title: 'Пункт в главном меню',
      subtitle: boolText(store.menuItemEnabled()),
      action: 'menu'
    },
    {
      title: 'Приоритет качества',
      subtitle: labelForQuality(store.preferredQuality()),
      action: 'quality'
    },
    {
      title: 'Приоритет озвучки',
      subtitle: store.preferredVoice() === 'original' ? 'Оригинал' : 'Любая',
      action: 'voice'
    },
    {
      title: 'Провайдер по умолчанию',
      subtitle: store.preferredProvider() === 'auto' ? 'Авто' : providerName(store.preferredProvider()),
      action: 'provider'
    },
    {
      title: 'Прямая ссылка',
      subtitle: store.directUrl() ? util.hostOf(store.directUrl()) || 'задан' : 'не задана',
      action: 'direct'
    },
    {
      title: 'Lampac',
      subtitle: store.lampacUrl() ? 'сервер указан, контракт не подтверждён' : 'не подключён',
      action: 'lampac'
    },
    {
      title: 'Очистить историю просмотра',
      subtitle: store.historyCount() + ' записей',
      action: 'clear_history'
    },
    { title: 'Диагностика', action: 'diag' },
    { title: 'Закрыть', action: 'close' }
  ]

  showSelect('TVSMART · настройки', items, function (item) {
    if (item.action === 'enabled') store.setField(store.SETTINGS.enabled, !store.isEnabled())
    if (item.action === 'auto') {
      store.setField(store.SETTINGS.autoSelect, !store.autoSelectEnabled())
      providers.clearCache()
      resolved = {}
    }
    if (item.action === 'progress') {
      store.setField(store.SETTINGS.saveProgress, !store.saveProgressEnabled())
      if (!store.saveProgressEnabled()) store.historyClear()
    }
    if (item.action === 'autocontinue') store.setField(store.SETTINGS.autoContinue, !store.autoContinueEnabled())
    if (item.action === 'saver') {
      store.setField(store.SETTINGS.dataSaver, !store.dataSaverEnabled())
      providers.clearCache()
      resolved = {}
    }
    if (item.action === 'card') store.setField(store.SETTINGS.cardButton, !store.cardButtonEnabled())
    if (item.action === 'menu') store.setField(store.SETTINGS.menuItem, !store.menuItemEnabled())
    if (item.action === 'quality') {
      var q = ['best', '1080p', '720p', '480p', 'auto']
      var qi = q.indexOf(store.preferredQuality())
      store.setField(store.SETTINGS.quality, q[(qi + 1) % q.length])
    }
    if (item.action === 'voice') {
      store.setField(store.SETTINGS.voice, store.preferredVoice() === 'original' ? 'any' : 'original')
    }
    if (item.action === 'provider') {
      var p = ['auto', 'demo', 'open']
      var pi = p.indexOf(store.preferredProvider())
      store.setField(store.SETTINGS.provider, p[(pi + 1) % p.length])
      providers.clearCache()
      resolved = {}
    }
    if (item.action === 'direct') return editDirect(store.directUrl())
    if (item.action === 'lampac') {
      showInfo('TVSMART · Lampac', [
        ['Статус', 'Провайдер отключён'],
        ['Причина', 'Контракт API не подтверждён. Без реального сервера TVSMART не может гарантировать формат ответа.'],
        ['Что нужно', 'Адрес вашего Lampac, тестовый запрос /lite/withsearch и письменное подтверждение контракта'],
        ['Документация', 'docs/PROVIDERS.md'],
        ['Адрес', store.lampacUrl() || 'не задан (Настройки → TVSMART → Lampac)']
      ])
      return false
    }
    if (item.action === 'clear_history') {
      store.historyClear()
      notify('История просмотра TVSMART очищена')
    }
    if (item.action === 'diag') return openDiagnostics()
    if (item.action === 'close') return true

    updateEntryPoints()

    setTimeout(openQuickSettings, 220)

    return true
  })
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                        */
/* ------------------------------------------------------------------ */

function diagnosticRows() {
  var catalog = providers.catalogState()
  var timing = store.timing()
  var attempts = store.attempts()
  var attemptList = attempts && attempts.list ? attempts.list : []
  var error = store.lastError()
  var state = player.state()
  var rows = []

  rows.push([null, 'Плагин и платформа'])
  rows.push(['Версия TVSMART Online', VERSION])
  rows.push(['Версия Lampa', (window.Lampa && window.Lampa.Manifest && window.Lampa.Manifest.app_version) || 'Нет данных'])
  rows.push(['Цифровая версия Lampa', (window.Lampa && window.Lampa.Manifest && window.Lampa.Manifest.app_digital) || 'Нет данных'])
  rows.push(['Платформа', platformName()])
  rows.push(['Плеер Lampa', state.ready ? 'доступен' : 'НЕДОСТУПЕН'])
  rows.push(['Сессия воспроизведения', state.active
    ? state.session.title + ' · ' + state.session.provider + '/' + state.session.quality + ' · ' + util.hms(state.session.current)
    : 'нет'])

  rows.push([null, 'Каталог'])
  rows.push(['Источник', catalog.source === 'network' ? 'GitHub Pages' : 'встроенная копия'])
  rows.push(['Фильмов', String(catalog.count || 0)])
  rows.push(['Последнее обновление', catalog.at || 'Нет данных'])
  rows.push(['Ошибка обновления', catalog.error || 'нет'])

  rows.push([null, 'Провайдеры'])
  var list = providers.all()

  for (var i = 0; i < list.length; i++) {
    var provider = list[i]
    var status = provider.status === 'ready'
      ? (providers.isUsable(provider) ? 'активен' : 'выключен')
      : (provider.status === 'requires' ? 'требует подключения' : 'не проверен')

    rows.push([provider.name, status + ' · ' + provider.description])
  }

  rows.push([null, 'Попытки разрешения источников'])

  if (!attemptList.length) rows.push(['Попытки', 'Нет данных'])

  for (var j = 0; j < attemptList.length && j < 8; j++) {
    var attempt = attemptList[j]

    rows.push([
      attempt.name + ' · ' + attempt.phase,
      (attempt.ok ? 'ok, найдено ' + attempt.found : 'ошибка: ' + (attempt.error || 'нет данных')) +
        ' · ' + util.humanMs(attempt.ms)
    ])
  }

  rows.push([null, 'Воспроизведение'])
  rows.push(['Последний старт', timing ? util.humanMs(timing.ms) + ' · ' + timing.provider + '/' + timing.quality : 'Нет данных'])
  rows.push(['Последний запуск', timing ? timing.title + ' (' + timing.at + ')' : 'Нет данных'])
  rows.push(['История просмотра', store.historyCount() + ' записей'])
  rows.push(['Статистика источников', String(Object.keys(store.statsAll()).length) + ' записей'])
  rows.push(['HTTP-кеш', String(http.cacheSize()) + ' записей'])
  rows.push(['Последняя ошибка', error ? error.m + ' (' + error.t + ')' : 'Нет данных'])

  rows.push([null, 'Рейтинг источников'])
  rows.push(['Веса', '30% успех · 20% скорость · 20% озвучка · 15% качество · 10% без рекламы · 5% прошлый выбор'])

  return rows
}

function platformName() {
  try {
    if (window.Lampa && window.Lampa.Platform && util.isFunction(window.Lampa.Platform.get)) return window.Lampa.Platform.get() || 'неизвестно'
  }
  catch (e) { /* ignore */ }

  return 'неизвестно'
}

function openDiagnostics() {
  showInfo('TVSMART · диагностика', diagnosticRows(), [
    {
      name: 'Проверить провайдеров',
      onSelect: function () {
        closeModal()
        notify('TVSMART: проверяю провайдеров…')
        providers.health().then(function (results) {
          var rows = []

          for (var i = 0; i < results.length; i++) {
            rows.push([results[i].name, (results[i].ok ? 'доступен' : 'недоступен') + ' · ' + util.humanMs(results[i].ms)])
            rows.push(['  Детали', results[i].detail || 'Нет данных'])
          }

          showInfo('TVSMART · проверка провайдеров', rows)
        })
      }
    },
    {
      name: 'Обновить каталог',
      onSelect: function () {
        closeModal()
        providers.refreshCatalog({ cache: false }).then(function (result) {
          notify(result.ok ? 'Каталог обновлён: ' + result.count + ' фильмов' : 'Каталог: ' + (result.error || 'встроенная копия'), result.ok ? 'success' : 'error')
          openDiagnostics()
        })
      }
    },
    {
      name: 'Очистить историю',
      onSelect: function () {
        store.historyClear()
        closeModal()
        notify('История просмотра очищена')
      }
    },
    {
      name: 'Очистить диагностику',
      onSelect: function () {
        store.clearDiagnostics()
        closeModal()
        notify('Диагностика TVSMART очищена')
      }
    }
  ])
}

/* ------------------------------------------------------------------ */
/* Settings section                                                   */
/* ------------------------------------------------------------------ */

var ICON = '<svg viewBox="0 0 24 24" width="26" height="26">' +
  '<path fill="currentColor" d="M2 5h20a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-8v1.5h3a1 1 0 1 1 0 2H7a1 1 0 1 1 0-2h3V19H2a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v10h18V7H3zm6.5 1.8l4.6 2.7-4.6 2.7V8.8z"/>' +
  '</svg>'

function addSettings() {
  if (!window.Lampa || !window.Lampa.SettingsApi) return

  try {
    window.Lampa.SettingsApi.addComponent({
      component: 'tvsmart',
      name: 'TVSMART',
      icon: ICON
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.enabled, type: 'trigger', default: true },
      field: { name: 'Включить TVSMART', description: 'Кнопка на карточке, каталог и меню плагина' },
      onChange: function (value) {
        notify('TVSMART: ' + (value === true || value === 'true' ? 'включён' : 'выключен'))
        updateEntryPoints()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.cardButton, type: 'trigger', default: true },
      field: { name: 'Кнопка на карточке фильма', description: 'TVSMART в блоке кнопок полной карточки' },
      onChange: function () {
        updateEntryPoints()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.menuItem, type: 'trigger', default: false },
      field: { name: 'Пункт в главном меню', description: 'Быстрый вход в открытый каталог' },
      onChange: function () {
        updateEntryPoints()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: {
        name: store.SETTINGS.quality,
        type: 'select',
        values: { best: 'Лучшее доступное', '1080p': '1080p', '720p': '720p', '480p': '480p', auto: 'Авто' },
        default: 'best'
      },
      field: { name: 'Приоритет качества', description: 'Влияет на оценку источников (вес 15%)' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: {
        name: store.SETTINGS.voice,
        type: 'select',
        values: { any: 'Любая', original: 'Оригинал' },
        default: 'any'
      },
      field: { name: 'Приоритет озвучки', description: 'Влияет на оценку источников (вес 20%)' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: {
        name: store.SETTINGS.provider,
        type: 'select',
        values: { auto: 'Авто', demo: 'Демо', open: 'Открытый каталог' },
        default: 'auto'
      },
      field: { name: 'Провайдер по умолчанию', description: 'Прямая ссылка и Lampac подключаются отдельно' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.direct, type: 'input', values: '', default: '', placeholder: 'https://example.com/video.mp4' },
      field: { name: 'Прямая ссылка', description: 'Только HTTPS: MP4, M3U8 или MPD' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.lampac, type: 'input', values: '', default: '', placeholder: 'http://192.168.1.10:8090' },
      field: { name: 'Lampac: адрес сервера', description: 'Провайдер отключён до подтверждения контракта API' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.autoSelect, type: 'trigger', default: true },
      field: { name: 'Автоматический выбор источника', description: 'Рейтинг TVSMART выбирает лучший поток' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.lastSuccess, type: 'trigger', default: true },
      field: { name: 'Запускать последнюю успешную версию', description: 'Учитывать прошлый выбор в рейтинге (вес 5%)' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.saveProgress, type: 'trigger', default: true },
      field: { name: 'Сохранять прогресс просмотра', description: 'Своя история TVSMART для продолжения' },
      onChange: function () {
        if (!store.saveProgressEnabled()) store.historyClear()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.autoContinue, type: 'trigger', default: false },
      field: { name: 'Продолжать автоматически', description: 'Открывать с последней позиции без вопроса' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.dataSaver, type: 'trigger', default: false },
      field: { name: 'Экономия трафика', description: 'Предпочитать 480p и ниже при равном рейтинге' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.timeout, type: 'input', values: '', default: '12', placeholder: '12' },
      field: { name: 'Таймаут запроса, секунды', description: 'От 4 до 60 секунд; по умолчанию 12' },
      onChange: function () {
        providers.clearCache()
        resolved = {}
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.diagnostics, type: 'trigger', default: true },
      field: { name: 'Вести диагностику', description: 'Локальный журнал без временных ссылок' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_reset', type: 'button', default: '' },
      field: { name: 'Сбросить настройки и данные TVSMART' },
      onChange: function () {
        store.resetAll(true)
        providers.clearCache()
        resolved = {}

        notify('Настройки TVSMART сброшены')
        updateEntryPoints()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_clear_cache', type: 'button', default: '' },
      field: { name: 'Очистить кэш TVSMART' },
      onChange: function () {
        providers.clearCache()
        http.clearCache()
        resolved = {}

        notify('Кэш TVSMART очищен')
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_catalog', type: 'button', default: '' },
      field: { name: 'Открыть каталог TVSMART' },
      onChange: function () {
        openCatalog()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_diag', type: 'button', default: '' },
      field: { name: 'Диагностика и проверка провайдеров' },
      onChange: function () {
        openDiagnostics()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_clear_history', type: 'button', default: '' },
      field: { name: 'Очистить историю просмотра' },
      onChange: function () {
        store.historyClear()
        notify('История просмотра TVSMART очищена')
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: 'tvsmart_online_version', type: 'static', default: '' },
      field: { name: 'Версия TVSMART Online: ' + VERSION },
      onRender: function (item) {
        item.addClass('tvsmart-settings-version')
      }
    })
  }
  catch (e) {
    store.diagPush('error', 'регистрация настроек: ' + (e && e.message ? e.message : e))
  }
}

/* ------------------------------------------------------------------ */
/* Entry points                                                       */
/* ------------------------------------------------------------------ */

function icon(size) {
  return '<svg viewBox="0 0 24 24" width="' + (size || 21) + '" height="' + (size || 21) + '">' +
    '<path fill="currentColor" d="M2 5h20a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-8v1.5h3a1 1 0 1 1 0 2H7a1 1 0 1 1 0-2h3V19H2a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v10h18V7H3zm6.5 1.8l4.6 2.7-4.6 2.7V8.8z"/>' +
    '</svg>'
}

function addMenuItem() {
  try {
    var list = $('.menu .menu__list').eq(0)

    if (!list.length) return
    if (list.find('[data-tvsmart-online]').length) {
      entry.menu = list.find('[data-tvsmart-online]')
      return
    }

    var item = $('<li class="menu__item selector tvsmart-menu-item" data-tvsmart-online="1">' +
      '<div class="menu__ico">' + icon(24) + '</div>' +
      '<div class="menu__text">TVSMART</div>' +
      '</li>')

    item.on('hover:enter', function () {
      openCatalog()
    })

    list.append(item)

    entry.menu = item
  }
  catch (e) {
    store.diagPush('error', 'пункт меню: ' + (e && e.message ? e.message : e))
  }
}

function removeMenuItem() {
  try {
    $('[data-tvsmart-online]').remove()
    entry.menu = null
  }
  catch (e) { /* ignore */ }
}

function onFull(event) {
  try {
    if (!event || event.type !== 'complite' || !event.body) return
    if (!store.isEnabled() || !store.cardButtonEnabled()) return

    var card = event.data && event.data.movie

    if (!card) return

    var container = event.body.find('.full-start-new__buttons')

    if (!container.length) return
    if (container.find('[data-tvsmart-online-button]').length) return

    var button = $('<div class="full-start__button selector tvsmart-full-button" data-tvsmart-online-button="1">' +
      icon(21) + '<span>TVSMART</span></div>')

    button.on('hover:enter', function (e) {
      if (e && e.stopPropagation) e.stopPropagation()

      openCardMenu(card)
    })

    container.append(button)

    entry.button = button
  }
  catch (e) {
    store.diagPush('error', 'кнопка на карточке: ' + (e && e.message ? e.message : e))
  }
}

function updateEntryPoints() {
  var enabled = store.isEnabled()

  if (enabled && store.menuItemEnabled()) addMenuItem()
  else removeMenuItem()

  try {
    $('[data-tvsmart-online-button]').toggleClass('hide', !enabled || !store.cardButtonEnabled())
  }
  catch (e) { /* ignore */ }
}

function registerManifest() {
  try {
    window.Lampa.Manifest.plugins = {
      type: 'video',
      version: VERSION,
      name: 'TVSMART',
      description: 'Открытый каталог и выбор источника',
      component: 'tvsmart',
      onContextMenu: function () {
        return {
          title: 'TVSMART',
          name: 'TVSMART',
          description: 'Открытый каталог и выбор источника'
        }
      },
      onContextLauch: function (card) {
        openCardMenu(card)
      }
    }
  }
  catch (e) {
    store.diagPush('error', 'регистрация в контекстном меню: ' + (e && e.message ? e.message : e))
  }
}

function injectCss() {
  try {
    if ($('#tvsmart-online-css').length) return

    var css = '<style id="tvsmart-online-css">' +
      '.tvsmart{--tvsmart-bg:#101114;--tvsmart-bg2:#191B20;--tvsmart-card:#23262D;--tvsmart-text:#FFFFFF;--tvsmart-muted:#A7ABB4;--tvsmart-accent:#7C5CFC;--tvsmart-accent2:#37D6C0;--tvsmart-success:#31C48D;--tvsmart-error:#F05252;color:var(--tvsmart-text);font-size:1.06em;line-height:1.45}' +
      '.tvsmart-info__section{margin:1.15em 0 .35em;font-weight:600;font-size:.86em;letter-spacing:.06em;text-transform:uppercase;color:var(--tvsmart-accent2)}' +
      '.tvsmart-info__section:first-child{margin-top:0}' +
      '.tvsmart-info__row{display:flex;padding:.5em 0;border-bottom:1px solid rgba(255,255,255,.07)}' +
      '.tvsmart-info__key{flex:0 0 44%;padding-right:1em;color:var(--tvsmart-muted)}' +
      '.tvsmart-info__value{flex:1 1 auto;color:var(--tvsmart-text);word-break:break-word}' +
      '.tvsmart-full-button{position:relative}' +
      '.tvsmart-full-button svg{width:21px;height:21px;margin-right:.45em;vertical-align:middle;color:var(--tvsmart-accent2)}' +
      '.tvsmart-full-button:after{content:"";position:absolute;top:8px;right:10px;width:6px;height:6px;border-radius:50%;background:var(--tvsmart-accent)}' +
      '.tvsmart-menu-item .menu__ico svg{color:var(--tvsmart-accent2)}' +
      '.tvsmart-settings-version{opacity:.65}' +
      '@media (min-width:1200px){.tvsmart{font-size:1.14em}.tvsmart-info__row{padding:.6em 0}}' +
      '@media (max-width:600px){.tvsmart-info__row{display:block}.tvsmart-info__key{padding:0 0 .2em}.tvsmart{font-size:1em}}' +
      '</style>'

    $('body').append(css)
  }
  catch (e) { /* ignore */ }
}

function init(config) {
  VERSION = (config && config.version) || VERSION

  injectCss()
  addSettings()
  registerManifest()
  updateEntryPoints()

  if (store.menuItemEnabled()) {
    setTimeout(function () {
      updateEntryPoints()
    }, 1500)
  }

  player.hook()

  try {
    window.Lampa.Listener.follow('full', onFull)
  }
  catch (e) {
    store.diagPush('error', 'подписка на карточку: ' + (e && e.message ? e.message : e))
  }

  providers.init()

  store.diagPush('init', 'TVSMART Online ' + VERSION + ' запущен')
}

module.exports = {
  init: init,
  openCardMenu: openCardMenu,
  openCatalog: openCatalog,
  openDirect: openDirect,
  openDiagnostics: openDiagnostics,
  openQuickSettings: openQuickSettings,
  updateEntryPoints: updateEntryPoints,
  injectCss: injectCss,
  addSettings: addSettings,
  registerManifest: registerManifest,
  onFull: onFull,
  diagnosticRows: diagnosticRows,
  version: function () { return VERSION }
}

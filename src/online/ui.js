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
var quality = require('./core/quality')
var matcher = require('./core/matcher')
var cache = require('./core/cache')
var clarification = require('./core/clarification')
var lampaInput = require('./core/lampa-input')
var player = require('./player')
var providers = require('./providers/index')

var rutube = require('./providers/rutube')

var VERSION = '1.3.0'

var entry = {
  menu: null,
  button: null
}

// VK Video Plugin registers its search as a Lampa search source. Lampa has no
// getter for registered sources, so the object is captured through the public
// `Search.addSource` hook and through the `sources` event of `Search.listener`.
var vkSource = null
var vkRequest = 0

// Every card interaction takes a generation token. A response that arrives
// after the user has left the card is ignored instead of opening a player.
var activeToken = 0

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

  if (store.dataSaverEnabled() && (quality === 'best' || quality === 'auto')) quality = 'saver'

  return {
    quality: quality === 'saver' ? '480p' : quality,
    voice: store.preferredVoice(),
    lastStreamId: store.lastSuccessEnabled() && history ? history.streamId : '',
    lastVoice: history && history.voice,
    stats: store.statsAll()
  }
}

function rankedStreams(streams, item, card) {
  // A "not above 720p" preference is a hard ceiling, applied before ranking so
  // a too-high rendition can never win on speed or history.
  var preference = store.preferredQuality()

  if (store.dataSaverEnabled() && (preference === 'best' || preference === 'auto')) preference = 'saver'

  return rank.rank(quality.allowed(streams || [], preference), rankContext(item, card))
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
  activeToken = player.nextGeneration()

  var token = activeToken

  notify(force ? 'TVSMART: обновляю поиск…' : 'TVSMART: ищу источники…')

  return providers.resolveCard(card, { force: force === true }).then(function (result) {
    return util.assign({}, result, { token: token, stale: !player.isCurrent(token) })
  })
}

/**
 * Only start playback if the user is still inside the same card interaction.
 */
function canPlay(result) {
  if (!result) return false
  if (result.stale === true) return false
  if (result.token && !player.isCurrent(result.token)) return false

  return true
}

function playStream(result, stream, card, options) {
  options = options || {}

  if (!canPlay(result)) {
    store.diagPush('playback', 'карточка закрыта, запуск отменён')
    return false
  }

  var item = itemForStream(result, stream)

  if (card) item.card = card

  player.open(item, stream, {
    streams: result.streams,
    card: card,
    resume: options.resume !== false,
    token: result.token,
    force: options.force === true
  })

  return true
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

/**
 * Route "Смотреть"/"Продолжить" to the series browser when the confirmed
 * source is a series with real episodes, otherwise to normal playback.
 *
 * A series is only entered through a *confirmed* match (resolveCard already
 * filters those), and the user still picks the episode, so a film is never
 * silently replaced by an episode.
 */
function playOrBrowseSeries(result, card, options) {
  if (!canPlay(result)) return false

  var sources = result.sources || []
  var series = null

  for (var i = 0; i < sources.length; i++) {
    if (isSeriesItem(sources[i])) {
      series = sources[i]
      break
    }
  }

  if (!series) return playBest(result, card, options)

  // Resume the remembered episode when the user pressed "Продолжить".
  var remembered = options && options.resume ? seriesRemembered(card) : {}

  if (remembered && remembered.season && remembered.episode) {
    var episode = {
      episode: remembered.episode,
      externalVideoId: remembered.episodeId || '',
      duration: 0
    }

    var provider = providers.byId(series.provider)

    if (provider && util.isFunction(provider.getStreams)) {
      seriesRemember(card, {})

      return playEpisode(series, card, result, remembered.season, episode)
    }
  }

  return browseSeries(series, card, result)
}

/**
 * "Сезоны и серии" entry: take the first confirmed source that has real
 * seasons. A provider without seasons is reported honestly.
 */
function showSeasonsEntry(result, card) {
  if (!canPlay(result)) return false

  var sources = result.sources || []
  var meaning = []

  for (var i = 0; i < sources.length; i++) {
    if (isSeriesItem(sources[i])) meaning.push(sources[i])
  }

  if (!meaning.length) {
    var names = []

    for (var s = 0; s < sources.length; s++) names.push(sources[s].providerName || providerName(sources[s].provider))

    notify(names.length
      ? 'У найденных источников нет списка серий (' + names.join(', ') + ')'
      : 'Сначала нужен подтверждённый источник', 'error')

    return false
  }

  if (meaning.length === 1) return browseSeries(meaning[0], card, result)

  var items = []

  for (var m = 0; m < meaning.length; m++) {
    items.push({
      title: meaning[m].title,
      subtitle: (meaning[m].providerName || providerName(meaning[m].provider)) + ' · ' +
        (meaning[m].seasonsTotal ? meaning[m].seasonsTotal + ' сезонов' : 'сезоны провайдера'),
      source: meaning[m]
    })
  }

  items.push({ title: 'Назад', source: null })

  showSelect('TVSMART · сериалы', items, function (choice) {
    if (!choice.source) return true

    return browseSeries(choice.source, card, result)
  })

  return true
}

/* ------------------------------------------------------------------ */
/* Card menu                                                          */
/* ------------------------------------------------------------------ */

/**
 * Installed Online MOD registers itself in Lampa.Manifest.plugins with
 * component "online_mod" and onContextLauch(card). No static endpoints here:
 * the extension owns its own search and playback.
 */
function onlineModPlugin() {
  var list = window.Lampa && window.Lampa.Manifest ? window.Lampa.Manifest.plugins : null

  if (!list) return null
  if (!list.length) return list.component === 'online_mod' ? list : null

  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].component === 'online_mod') return list[i]
  }

  return null
}

function launchOnlineMod(card) {
  var plugin = onlineModPlugin()

  if (!plugin || !util.isFunction(plugin.onContextLauch)) {
    notify('Online MOD не установлен: подключите online_mod.js', 'error')
    return true
  }

  try {
    plugin.onContextLauch(card)
  }
  catch (e) {
    store.diagPush('error', 'Online MOD: ' + (e && e.message ? e.message : e))
    notify('Online MOD не удалось запустить: ' + (e && e.message ? e.message : e), 'error')
  }

  return true
}

/**
 * VK Video Plugin registers its own search component "vkvideo_search" and a
 * Lampa search source. The query is built locally, so the search never depends
 * on vk-index.json or on any TVSMART provider.
 *
 * Lampa 3.5.3 exposes only {init, listener, open, render, addSource,
 * removeSource, close} on Lampa.Search: there is no getter for registered
 * sources. The source object can therefore only be captured through the public
 * addSource hook (plugin loaded after TVSMART) or through the "sources"/"create"
 * events of Search.listener (native search opened once).
 */
function cardYear(card) {
  return String((card && (card.year || card.release_date || card.first_air_date)) || '').slice(0, 4)
}

function vkVideoQuery(card) {
  var parts = [cardTitle(card)]
  var year = cardYear(card)

  if (year) parts.push('(' + year + ')')

  var remembered = seriesRemembered(card)

  if (remembered && remembered.season) {
    parts.push('сезон ' + remembered.season)

    if (remembered.episode) parts.push('серия ' + remembered.episode)
  }

  return parts.join(' ')
}

function isVkSource(source) {
  return !!(source && util.isFunction(source.search) && /vkontakte|vk\s*видео|vk video/i.test(String(source.title || '')))
}

function captureVkSource(source) {
  if (isVkSource(source)) vkSource = source

  return source
}

function hookVkSource() {
  var search = window.Lampa && window.Lampa.Search

  if (!search) return

  if (util.isFunction(search.addSource) && !search.addSource.__tvsmartVk) {
    var originalAdd = search.addSource
    var wrapped = function (source) {
      captureVkSource(source)
      return originalAdd.apply(this, arguments)
    }

    wrapped.__tvsmartVk = true
    search.addSource = wrapped
  }

  try {
    if (search.listener && util.isFunction(search.listener.follow) && !search.listener.__tvsmartVk) {
      search.listener.__tvsmartVk = true
      search.listener.follow('sources', function (event) {
        var sources = event && event.sources

        if (!sources || !util.isFunction(sources.listener.follow)) return

        sources.listener.follow('create', function (item) {
          captureVkSource(item && item.source)
        })
      })
    }
  }
  catch (e) { /* older Lampa builds may not expose a listener */ }
}

function vkMenuTitle(card) {
  return 'VK Видео · ' + cardTitle(card)
}

function vkCardsFrom(groups) {
  var cards = []

  for (var i = 0; i < groups.length; i++) {
    var list = groups[i] && groups[i].results || []

    for (var j = 0; j < list.length; j++) {
      if (list[j]) cards.push({ card: list[j], group: groups[i] })
    }
  }

  return cards
}

function openVkVideoCard(entry, query) {
  try {
    vkSource.onSelect({
      data: entry.group,
      line: null,
      query: query,
      element: entry.card,
      item_data: entry.card
    }, function () {})
  }
  catch (e) {
    store.diagPush('error', 'VK Видео: ' + (e && e.message ? e.message : e))
    notify('VK Видео не удалось открыть видео: ' + (e && e.message ? e.message : e), 'error')
  }
}

function showVkResults(cards, query, card) {
  var items = []
  var shown = Math.min(cards.length, 15)

  for (var i = 0; i < shown; i++) {
    var video = cards[i].card
    var subtitle = []

    if (video.channel) subtitle.push(video.channel)
    if (video.duration) subtitle.push(util.humanDuration(video.duration))
    if (video.views) subtitle.push(video.views + ' просмотров')

    items.push({
      title: video.title || 'без названия',
      subtitle: subtitle.join(' · '),
      entry: cards[i]
    })
  }

  items.push({ title: 'Назад', entry: null })

  showSelect(vkMenuTitle(card) + ' · найдено ' + cards.length, items, function (choice) {
    if (!choice.entry) return true

    openVkVideoCard(choice.entry, query)
    return true
  }, function () {
    vkRequest++

    try { if (util.isFunction(vkSource.onCancel)) vkSource.onCancel() }
    catch (e) { /* ignore */ }
  })
}

function runVkSearch(card, query) {
  var token = ++vkRequest

  notify('VK Видео: поиск «' + query + '»…')

  try {
    vkSource.search({ query: encodeURIComponent(query) }, function (data) {
      if (token !== vkRequest) return

      var cards = vkCardsFrom(data || [])

      if (!cards.length) {
        store.diagPush('vk', 'VK Видео: пустой ответ на «' + query + '»')
        notify('VK Видео: ничего не найдено по запросу «' + query + '»', 'error')
        return
      }

      showVkResults(cards, query, card)
    })
  }
  catch (e) {
    store.diagPush('error', 'VK Видео: ' + (e && e.message ? e.message : e))
    notify('VK Видео: поиск не удался: ' + (e && e.message ? e.message : e), 'error')
  }
}

function launchVkVideoSearch(card) {
  var lampa = window.Lampa
  var query = vkVideoQuery(card)

  hookVkSource()

  if (vkSource && util.isFunction(vkSource.search)) {
    runVkSearch(card, query)
    return true
  }

  var component = lampa && lampa.Component

  if (!component || !util.isFunction(component.get) || !component.get('vkvideo_search')) {
    notify('VK Video Plugin не установлен: подключите vkvideo.js', 'error')
    return true
  }

  // No supported access to the registered source: Lampa keeps sources in a
  // closure of Search/Sources and exposes no getter. Fall back to the plugin's
  // own screen, which performs the same search on its side.
  store.diagPush('vk', 'источник поиска VK недоступен: Lampa.Search не отдаёт список источников, ' +
    'открыт компонент vkvideo_search')

  try {
    lampa.Activity.push({
      component: 'vkvideo_search',
      title: 'VK Видео',
      query: query,
      url: '',
      page: 1
    })
  }
  catch (e) {
    store.diagPush('error', 'VK Видео: ' + (e && e.message ? e.message : e))
    notify('Не удалось открыть поиск VK Видео: ' + (e && e.message ? e.message : e), 'error')
  }

  return true
}

function rutubeQuery(card) {
  var parts = [cardTitle(card)]
  var year = cardYear(card)

  if (year) parts.push(year)

  var remembered = seriesRemembered(card)

  if (remembered && remembered.season) {
    parts.push('сезон ' + remembered.season)

    if (remembered.episode) parts.push('серия ' + remembered.episode)
  }

  return parts.join(' ')
}

function rutubeSearchPageUrl(query) {
  return 'https://rutube.ru/search/?query=' + encodeURIComponent(query)
}

function openExternalPage(url, title) {
  try {
    if (window.Lampa && window.Lampa.Platform && util.isFunction(window.Lampa.Platform.open)) {
      window.Lampa.Platform.open(url)
      return true
    }
  }
  catch (e) { /* fall through */ }

  try {
    var opened = window.open(url, '_blank')

    if (opened) return true
  }
  catch (e) { /* ignore */ }

  notify('Откройте вручную: ' + url)
  return false
}

/**
 * Open one live RUTUBE result through the official embed player.
 * The stream is built by the provider, so the iframe URL is always
 * rutube.ru/play/embed/<id> and never a file.
 */
function openRutubeLive(item, card, token) {
  if (!item) return true

  if (!player.isCurrent(token)) return true

  var target = util.assign({}, item)

  if (card) target.card = card

  rutube.getStreams(target).then(function (streams) {
    if (!player.isCurrent(token)) return true

    if (!streams.length) {
      notify('RUTUBE: поток не получен', 'error')
      return
    }

    player.open(target, streams[0], { streams: streams, resume: true, token: token })
  })

  return true
}

function showRutubeResults(found, query, card, token) {
  var items = []
  var shown = Math.min(found.length, 20)

  for (var i = 0; i < shown; i++) {
    var item = found[i]
    var subtitle = []

    if (item.author) subtitle.push(item.author)
    if (item.duration) subtitle.push(util.humanDuration(item.duration))
    if (item.official) subtitle.push('официальная запись')
    if (item.match) subtitle.push('совпадение ' + item.match.score)

    items.push({
      title: item.title + (item.year ? ' (' + item.year + ')' : ''),
      subtitle: subtitle.join(' · '),
      item: item
    })
  }

  // The official search page is always offered: it is the only result path
  // that works without any relay when the API is blocked by CORS.
  items.push({
    title: 'Открыть поиск на rutube.ru',
    subtitle: 'Официальная страница поиска в браузере или на телевизоре',
    item: null,
    external: true
  })

  showSelect('RUTUBE · ' + cardTitle(card) + ' · найдено ' + found.length, items, function (choice) {
    if (!choice.item) {
      openExternalPage(rutubeSearchPageUrl(query), cardTitle(card))
      return true
    }

    return openRutubeLive(choice.item, card, token)
  }, function () {
    player.cancelAll()
  })
}

/**
 * Dynamic RUTUBE search for a Lampa card.
 *
 * It asks the official API (see core/rutube-search.js) with the card title and
 * year, then shows every publishable film. No static catalog and no cap: the
 * list is whatever RUTUBE returns now.
 *
 * If the browser blocks the request (CORS), the user is told so and offered
 * the official search page plus the relay setting, instead of an empty list.
 */
function launchRutubeSearch(card) {
  var query = rutubeQuery(card)
  var token = player.nextGeneration()

  notify('RUTUBE: поиск «' + query + '»…')

  rutube.liveSearch({ title: cardTitle(card), year: cardYear(card) }).then(function (live) {
    if (!player.isCurrent(token)) return

    var found = live.items || []

    if (!found.length) {
      var rows = [
        ['Запрос', query],
        ['Результат', live.ok ? 'RUTUBE не вернул полнометражных фильмов' : 'Поиск не выполнен'],
        ['Причина', live.error || 'нет совпадений']
      ]

      if (live.code === 'cors' || live.code === 'network') {
        rows.push([null, 'Почему'])
        rows.push(['Транспорт', 'Lampa.Reguest.native доступен не на всех платформах'])
        rows.push(['CORS', 'API rutube.ru не отдаёт Access-Control-Allow-Origin для страницы Lampa'])
        rows.push(['Или', 'Откройте официальную страницу поиска кнопкой ниже'])
      }

      showInfo('RUTUBE · ' + cardTitle(card), rows, [{
        name: 'Открыть поиск на rutube.ru',
        onSelect: function () {
          closeModal()
          openExternalPage(rutubeSearchPageUrl(query), cardTitle(card))
        }
      }])

      return
    }

    if (live.ok === false) {
      store.diagPush('rutube', 'поиск вернул только индекс: ' + live.error)
    }

    showRutubeResults(found, query, card, token)
  }).catch(function (error) {
    if (!player.isCurrent(token)) return

    store.diagPush('error', 'RUTUBE поиск: ' + (error && error.message ? error.message : error))
    notify('RUTUBE: поиск не удался', 'error')
  })

  return true
}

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
      title: 'Продолжить',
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
    title: 'Сезоны и серии',
    subtitle: 'Реальные сезоны сериала, если провайдер их отдаёт',
    action: 'seasons'
  })

  items.push({
    title: 'Источники',
    subtitle: 'Провайдеры, тип воспроизведения и доступность',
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
    title: 'Субтитры',
    subtitle: 'Доступны только если источник их отдаёт',
    action: 'subtitles'
  })

  items.push({
    title: 'Другие варианты',
    subtitle: 'Все потоки с оценкой TVSMART',
    action: 'variants'
  })

  items.push({
    title: 'Online MOD',
    subtitle: 'Открыть установленное расширение на этой карточке',
    action: 'online-mod'
  })

  items.push({
    title: 'Искать в VK Видео',
    subtitle: 'Название, год и выбранная серия через установленный VK Video Plugin',
    action: 'vk-video'
  })

  items.push({
    title: 'Искать в RUTUBE',
    subtitle: 'Динамический поиск по названию и году через официальный API RUTUBE',
    action: 'rutube-search'
  })

  items.push({
    title: 'Информация о фильме',
    subtitle: 'Название, год, совпадение, лицензия',
    action: 'info'
  })

  var clarification = clarificationOf(card)

  items.push({
    title: clarification ? 'Уточнить поиск' : 'Уточнить поиск',
    subtitle: clarification
      ? 'Выбрано: ' + clarification.title + (clarification.year ? ' (' + clarification.year + ')' : '') + ' · ' + clarification.provider
      : 'Выбрать другой фильм вручную, если совпадение неверное',
    action: 'clarify'
  })

  if (clarification) {
    items.push({
      title: 'Сбросить уточнение',
      subtitle: 'Забыть ручной выбор для этой карточки',
      action: 'clarify-reset'
    })
  }

  items.push({
    title: 'Обновить поиск',
    subtitle: 'Игнорировать кеш и запросить заново',
    action: 'refresh'
  })

  items.push({
    title: 'Открытый каталог',
    subtitle: 'Полнометражные фильмы и короткометражки',
    action: 'catalog'
  })

  items.push({ title: 'Прямая ссылка', action: 'direct' })
  items.push({ title: 'Настройки', action: 'settings' })
  items.push({ title: 'Диагностика', action: 'diag' })
  items.push({ title: 'Закрыть', action: 'close' })

  showSelect(title, items, function (item) {
    if (item.action === 'continue') return resolveCard(card).then(function (result) { playOrBrowseSeries(result, card, { resume: true }) })
    if (item.action === 'watch') return resolveCard(card).then(function (result) { playOrBrowseSeries(result, card, { resume: false }) })
    if (item.action === 'seasons') return resolveCard(card).then(function (result) { showSeasonsEntry(result, card) })
    if (item.action === 'sources') return resolveCard(card).then(function (result) { showSources(result, card) })
    if (item.action === 'quality') return resolveCard(card).then(function (result) { showQuality(result, card) })
    if (item.action === 'voice') return resolveCard(card).then(function (result) { showVoice(result, card) })
    if (item.action === 'subtitles') return resolveCard(card).then(function (result) { showSubtitles(result, card) })
    if (item.action === 'variants') return resolveCard(card).then(function (result) { showVariants(result.streams, card, 'TVSMART · варианты') })
    if (item.action === 'info') return resolveCard(card).then(function (result) { showMatchInfo(card, result) })
    if (item.action === 'online-mod') return launchOnlineMod(card)
    if (item.action === 'vk-video') return launchVkVideoSearch(card)
    if (item.action === 'rutube-search') return launchRutubeSearch(card)
    if (item.action === 'clarify') return chooseClarification(card)
    if (item.action === 'clarify-reset') return resetClarification(card)
    if (item.action === 'refresh') return resolveCard(card, true).then(function (result) {
      notify('TVSMART: кеш поиска сброшен, найдено ' + (result.streams ? result.streams.length : 0) + ' потоков', result.streams && result.streams.length ? 'success' : 'error')
      return showVariants(result.streams, card, 'TVSMART · после обновления')
    })
    if (item.action === 'catalog') return openCatalog()
    if (item.action === 'direct') return openDirect()
    if (item.action === 'settings') return openQuickSettings()
    if (item.action === 'diag') return openDiagnostics()
    if (item.action === 'close') return true
    return true
  }, function () {
    // Back: cancel pending work so a late answer cannot open the player.
    player.cancelAll()
    store.diagPush('ui', 'карточка закрыта, запросы отменены')
  })
}

/* ------------------------------------------------------------------ */
/* Sources / quality / voice / variants                               */
/* ------------------------------------------------------------------ */

function providerName(id) {
  var provider = providers.byId(id)

  return provider ? provider.name : id
}

function modeLabel(stream) {
  var router = require('./playback/router')
  var info = router.classify(stream)

  if (info.mode === router.MODES.NATIVE_MP4) return 'MP4'
  if (info.mode === router.MODES.NATIVE_HLS) return 'HLS'
  if (info.mode === router.MODES.NATIVE_DASH) return 'DASH'
  if (info.mode === router.MODES.VK_EMBED) return 'VK embed'
  if (info.mode === router.MODES.RUTUBE_EMBED) return 'RUTUBE'
  if (info.mode === router.MODES.PARTNER_EMBED) return 'embed'
  if (info.mode === router.MODES.EXTERNAL) return 'внешний'

  return 'неизвестно'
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

  // Always expose the manual VK path, even with an empty catalog.
  items.push({
    title: 'VK Видео по ссылке',
    subtitle: 'Публичная ссылка vk.com/video или vkvideo.ru — официальный плеер',
    providerId: 'vk-url'
  })

  items.push({
    title: 'RUTUBE по ссылке',
    subtitle: 'Публичная ссылка rutube.ru/video/… — официальный плеер RUTUBE',
    providerId: 'rutube-url'
  })

  items.push({ title: 'Все варианты', subtitle: 'Единый список по оценке', providerId: 'all' })
  items.push({ title: 'Назад', providerId: 'back' })

  showSelect('TVSMART · источники', items, function (item) {
    if (item.providerId === 'back') return true
    if (item.providerId === 'all') return showVariants(result.streams, card, 'TVSMART · все варианты')
    if (item.providerId === 'vk-url') return openVkUrl()
    if (item.providerId === 'rutube-url') return openRutubeUrl()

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
      subtitle: groups[i].stream.providerName + ' · ' + groups[i].stream.voice + ' · ' + modeLabel(groups[i].stream) +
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

function showSubtitles(result, card) {
  var items = []
  var seen = {}

  for (var i = 0; i < result.streams.length; i++) {
    var subtitles = result.streams[i].subtitles || []

    for (var j = 0; j < subtitles.length; j++) {
      var subtitle = subtitles[j]
      var name = subtitle.name || subtitle.language || subtitle.lang || ('Дорожка ' + (j + 1))

      if (seen[name]) continue

      seen[name] = true

      items.push({
        title: name,
        subtitle: result.streams[i].providerName + ' · ' + (subtitle.url ? util.hostOf(subtitle.url) : 'адрес не указан'),
        stream: result.streams[i]
      })
    }
  }

  if (!items.length) {
    showInfo('TVSMART · субтитры', [
      ['Результат', 'Ни один источник не отдал файл субтитров'],
      ['Почему', 'TVSMART не создаёт субтитры сам и не подключает сторонние базы без подтверждённого права'],
      ['Что можно сделать', 'Выбрать источник, который уже содержит встроенные субтитры']
    ])

    return
  }

  items.push({ title: 'Назад', stream: null })

  showSelect('TVSMART · субтитры', items, function (item) {
    if (!item.stream) return true

    return playStream(result, item.stream, card, { resume: true })
  })
}

function showMatchInfo(card, result) {
  var rows = []
  var source = result.sources && result.sources[0]

  rows.push([null, 'Карточка Lampa'])
  rows.push(['Название', cardTitle(card)])
  rows.push(['Оригинальное название', card.original_title || card.original_name || 'Нет данных'])
  rows.push(['Год', card.year || String(card.release_date || card.first_air_date || '').slice(0, 4) || 'Нет данных'])

  if (source) {
    rows.push([null, 'Совпадение TVSMART'])
    rows.push(['Найдено', source.title + (source.year ? ' (' + source.year + ')' : '')])
    rows.push(['Метод', (source.match && source.match.method) || 'не указан'])
    rows.push(['Уверенность', source.match ? source.match.score + ' / 100' : 'Нет данных'])

    var reasons = (source.match && source.match.reasons) || []

    for (var i = 0; i < reasons.length; i++) rows.push(['  Причина ' + (i + 1), reasons[i]])

    rows.push([null, 'Лицензия источника'])
    rows.push(['Автор', source.author || 'Нет данных'])
    rows.push(['Лицензия', source.license || 'Нет данных'])
    rows.push(['Ссылка на лицензию', source.licenseUrl || 'Нет данных'])
    rows.push(['Страница источника', source.sourceUrl || 'Нет данных'])
    rows.push(['Монетизация', source.monetization ? 'разрешена' : 'запрещена (по умолчанию для внешних источников)'])
  }
  else {
    rows.push([null, 'Совпадение TVSMART'])
    rows.push(['Результат', result.error || 'Источник не найден'])
  }

  rows.push([null, 'Проверка'])
  rows.push(['Потоков найдено', String((result.streams || []).length)])
  rows.push(['Точных совпадений', String((result.items || []).length)])

  var partial = result.partial || []

  rows.push(['Частичных совпадений', String(partial.length)])

  for (var p = 0; p < partial.length && p < 4; p++) {
    rows.push(['  Вариант ' + (p + 1), partial[p].title + (partial[p].year ? ' (' + partial[p].year + ')' : '') + ' · ' + partial[p].match.score + ' / 100'])
  }

  showInfo('TVSMART · информация', rows, partial.length ? [{
    name: 'Частичные совпадения',
    onSelect: function () {
      closeModal()
      showPartial(partial, card)
    }
  }] : null)
}

function showPartial(list, card) {
  var items = []

  for (var i = 0; i < list.length; i++) {
    items.push({
      title: list[i].title + (list[i].year ? ' (' + list[i].year + ')' : ''),
      subtitle: 'совпадение ' + (list[i].match ? list[i].match.score : 0) + ' / 100 · это может быть другой фильм',
      item: list[i]
    })
  }

  items.push({ title: 'Все найденные варианты', subtitle: 'Полный список без ограничений', item: null, all: true })
  items.push({ title: 'Назад', item: null })

  showSelect('TVSMART · частичные совпадения', items, function (selected) {
    if (selected.all) return showAllFound(card)

    if (!selected.item) return true

    // Remember the user's own decision: the next time this card is opened the
    // exact same record is used, not a fresh fuzzy guess (Этап 8).
    var remembered = clarification.remember(card, selected.item)

    notify('TVSMART: выбрано «' + remembered.title + '». Выбор запомнен.')

    return playRemembered(card, remembered)
  })
}

/**
 * Show every candidate (confident and partial) so the user can pick a film the
 * matcher refused to auto-select. Ordering is the matcher's score, highest
 * first; nothing is cut to an arbitrary first six (Ошибка 5.8).
 */
function showAllFound(card) {
  resolveCandidates(card, function (result) {
    var items = []
    var list = (result.candidates || []).slice()

    for (var i = 0; i < list.length; i++) {
      items.push({
        title: (list[i].title || 'без названия') + (list[i].year ? ' (' + list[i].year + ')' : ''),
        subtitle: (list[i].providerName || list[i].provider || '') + ' · ' +
          (list[i].match ? 'совпадение ' + list[i].match.score + ' / 100' : 'без оценки'),
        item: list[i]
      })
    }

    if (!items.length) {
      showInfo('TVSMART · уточнение', [
        ['Результат', 'Ни один провайдер не вернул кандидатов'],
        ['Совет', 'Проверьте название и год в карточке или добавьте прямую ссылку']
      ])

      return
    }

    items.push({ title: 'Назад', item: null })

    showSelect('TVSMART · все кандидаты', items, function (selected) {
      if (!selected.item) return true

      var remembered = clarification.remember(card, selected.item)

      return playRemembered(card, remembered)
    })
  })
}

function clarificationOf(card) {
  return clarification.get(card, 'any') || clarification.get(card, 'catalog') || null
}

/**
 * Offer the remembered record again, warning if it disappeared from the
 * provider instead of silently playing something else.
 */
function playRemembered(card, entry) {
  var provider = providers.byId(entry.provider)

  if (!provider) {
    notify('Провайдер «' + entry.provider + '» больше не доступен', 'error')
    clarification.forget(card, entry.provider)

    return true
  }

  notify('TVSMART: открываю «' + entry.title + '»…')

  return Promise.resolve(provider.search({ title: entry.title, year: entry.year, original_title: entry.originalTitle }, {}))
    .then(function (items) {
      var verdict = clarification.check(entry, items)

      if (!verdict.valid) {
        clarification.forget(card, entry.provider)
        notify('TVSMART: ' + verdict.reason + '. Выберите фильм заново.', 'error')

        return chooseClarification(card)
      }

      var chosen = null

      for (var i = 0; i < items.length; i++) {
        if (String(items[i].id || '') === String(entry.itemId)) {
          chosen = items[i]
          break
        }
      }

      if (!chosen) chosen = items[0]

      chosen.provider = entry.provider
      chosen.providerName = entry.providerName

      return providers.resolveItem(chosen).then(function (result) {
        if (!result.streams.length) {
          notify('У выбранного фильма нет потоков', 'error')
          return true
        }

        return showVariants(result.streams, card, 'TVSMART · ' + entry.title)
      })
    })
    .catch(function (error) {
      notify('TVSMART: ' + (error && error.message ? error.message : error), 'error')
      return true
    })
}

function chooseClarification(card) {
  showAllFound(card)

  return true
}

function resetClarification(card) {
  clarification.forget(card, 'catalog')
  clarification.forget(card, 'any')

  notify('TVSMART: уточнение сброшено. Поиск снова автоматический.')

  return true
}

/**
 * Candidates for a card without auto-selection: both confident matches and
 * partial ones, so the manual picker always has something to show.
 */
function resolveCandidates(card, callback) {
  var query = {
    title: cardTitle(card),
    original_title: card.original_title || card.original_name || '',
    year: String(card.release_date || card.first_air_date || card.year || '').slice(0, 4),
    imdb_id: card.imdb_id || '',
    tmdb_id: card.tmdb_id || '',
    kinopoisk_id: card.kinopoisk_id || ''
  }

  providers.searchAll(query, { force: true }).then(function (found) {
    var candidates = []

    for (var i = 0; i < found.items.length; i++) {
      var item = found.items[i]
      var verdict = matcher.match(query, item)

      item.match = { score: verdict.score, method: verdict.method, reasons: verdict.reasons }
      candidates.push(item)
    }

    for (var j = 0; j < (found.partial || []).length; j++) candidates.push(found.partial[j])

    candidates.sort(function (a, b) {
      return (b.match ? b.match.score : 0) - (a.match ? a.match.score : 0)
    })

    callback({ candidates: candidates, attempts: found.attempts || [] })
  }).catch(function (error) {
    notify('TVSMART: ' + (error && error.message ? error.message : error), 'error')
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
      subtitle: (stream.voice || 'Оригинал') + ' · ' + modeLabel(stream) + ' · оценка ' + stream.rank.percent + '% · ' +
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

    activeToken = player.nextGeneration()

    var current = activeToken
    var stream = item.stream

    notify('TVSMART: готовлю поток…')

    return player.open(itemForStream({ sources: [] }, stream), stream, {
      streams: streams,
      card: card,
      resume: true,
      token: current
    })
  })
}

/* ------------------------------------------------------------------ */
/* Series: seasons, episodes, next/previous                            */
/* ------------------------------------------------------------------ */

/**
 * Does this resolved item describe a series with real episodes?
 * A provider that returns no seasons must not be treated as "season 1".
 */
function isSeriesItem(item) {
  return !!(item && (item.type === 'serial' || item.type === 'series') && util.isFunction(providers.byId(item.provider) && providers.byId(item.provider).getSeasons))
}

/**
 * Remember the last chosen season/episode/voice per card in our own storage.
 * This is what makes "Продолжить" reopen the right episode after a restart.
 */
function seriesRemember(card, patch) {
  if (!card) return

  var key = 'series:' + cardKey(card)
  var current = {}

  try { current = JSON.parse(store.rawGet(key, '{}') || '{}') }
  catch (e) { current = {} }

  for (var field in patch) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) current[field] = patch[field]
  }

  store.rawSet(key, JSON.stringify(current))
}

function seriesRemembered(card) {
  if (!card) return {}

  var key = 'series:' + cardKey(card)

  try { return JSON.parse(store.rawGet(key, '{}') || '{}') }
  catch (e) { return {} }
}

/**
 * Open the season list of a series item, then the episode list of the chosen
 * season. All numbers come from the provider, never from array position.
 */
function browseSeries(item, card, result) {
  return providers.structureOf(item, {}).then(function (structure) {
    if (structure.errors.length) store.diagPush('series', structure.errors.join('; '))

    var seasons = structure.seasons || []

    if (!seasons.length) {
      // The provider has the item but no real seasons: play the item itself
      // (a film) instead of inventing a season.
      return openSeriesStreams(item, card, result, null)
    }

    var remembered = seriesRemembered(card)
    var list = []

    for (var i = 0; i < seasons.length; i++) {
      list.push({
        title: 'Сезон ' + seasons[i].season,
        subtitle: seasons[i].episodes + ' серий' +
          (remembered.season === seasons[i].season && remembered.episode ? ' · вы смотрели серию ' + remembered.episode : ''),
        season: seasons[i].season
      })
    }

    list.push({ title: 'Назад', season: null })

    showSelect('TVSMART · ' + (item.title || 'Сериал'), list, function (choice) {
      if (!choice.season) return true

      return showEpisodes(item, card, result, choice.season)
    })

    return true
  })
}

function showEpisodes(item, card, result, season) {
  return providers.structureOf(item, { season: season }).then(function (structure) {
    var episodes = structure.episodes || []
    var remembered = seriesRemembered(card)
    var list = []

    // The provider already sorted numerically; keep that order so 1,2,10 is
    // never 1,10,2.
    for (var i = 0; i < episodes.length; i++) {
      var episode = episodes[i]

      list.push({
        title: 'Серия ' + episode.episode + (episode.title && episode.title !== item.title ? ' · ' + episode.title : ''),
        subtitle: util.humanDuration(episode.duration || 0) +
          (remembered.season === season && remembered.episode === episode.episode ? ' · последняя выбранная' : ''),
        episode: episode
      })
    }

    if (!list.length) {
      notify('В этом сезоне нет доступных серий', 'error')
      return true
    }

    list.push({ title: 'Назад', episode: null })

    showSelect('TVSMART · Сезон ' + season, list, function (choice) {
      if (!choice.episode) return browseSeries(item, card, result)

      return playEpisode(item, card, result, season, choice.episode)
    })

    return true
  })
}

/**
 * Turn one provider episode into a stream and launch it, remembering the
 * season/episode so "Продолжить" and auto-next work.
 */
function playEpisode(item, card, result, season, episode) {
  var provider = providers.byId(item.provider)

  if (!provider || !util.isFunction(provider.getStreams)) {
    notify('Провайдер не умеет отдавать серии', 'error')
    return Promise.resolve(false)
  }

  seriesRemember(card, { season: season, episode: episode.episode, episodeId: episode.externalVideoId })

  return provider.getStreams(item, {
    season: season,
    episode: episode.episode,
    episodeId: episode.externalVideoId
  }).then(function (streams) {
    if (!streams || !streams.length) {
      notify('Серия не отдала поток', 'error')
      return false
    }

    var list = streams.slice()
    var chosen = list[0]

    for (var i = 0; i < list.length; i++) {
      if (String(list[i].externalVideoId) === String(episode.externalVideoId)) {
        chosen = list[i]
        break
      }
    }

    // Episode coordinates travel with the stream so history is per-episode.
    chosen.season = season
    chosen.episode = episode.episode

    if (!result) result = { streams: list, sources: [item], attempts: [], token: activeToken }

    result.streams = list

    return player.open(util.assign({}, item, { season: season, episode: episode.episode }), chosen, {
      streams: list,
      card: card,
      resume: true,
      token: activeToken,
      onClose: function (reason, position) {
        if (reason === 'ended' && store.autoContinueEnabled()) nextEpisode(item, card, result, season, episode.episode)
      }
    })
  })
}

/**
 * Next / previous episode inside the current season. When the season ends,
 * a next season is offered instead of silently jumping.
 */
function nextEpisode(item, card, result, season, episode, direction) {
  direction = direction || 1

  return providers.structureOf(item, { season: season }).then(function (structure) {
    var episodes = structure.episodes || []
    var index = -1

    for (var i = 0; i < episodes.length; i++) {
      if (Number(episodes[i].episode) === Number(episode)) index = i
    }

    var target = index > -1 ? episodes[index + direction] : null

    if (target) return playEpisode(item, card, result, season, target)

    if (direction > 0) {
      return providers.structureOf(item, {}).then(function (all) {
        var seasons = all.seasons || []
        var next = null

        for (var s = 0; s < seasons.length; s++) {
          if (seasons[s].season === season) next = seasons[s + 1]
        }

        if (!next) {
          notify('Это последняя серия')
          return false
        }

        return showEpisodes(item, card, result, next.season)
      })
    }

    notify('Это первая серия')

    return false
  })
}

/**
 * Open the streams of a series item without an episode selection (used for a
 * film-like record and as a fallback).
 */
function openSeriesStreams(item, card, result, episode) {
  var provider = providers.byId(item.provider)

  if (!provider || !util.isFunction(provider.getStreams)) {
    notify('Провайдер не отдал поток', 'error')
    return Promise.resolve(false)
  }

  return provider.getStreams(item, {}).then(function (streams) {
    if (!streams || !streams.length) {
      notify('Нет доступных потоков', 'error')
      return false
    }

    var list = streams.slice()

    return player.open(item, list[0], {
      streams: list,
      card: card,
      resume: true,
      token: activeToken
    })
  })
}

/**
 * After a series card is resolved, decide whether to show seasons or play.
 * Called from the card menu actions so the flow stays one action per press.
 */
function startSeries(item, card, result) {
  return browseSeries(item, card, result)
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

  var partial = (result && result.partial) || []

  if (partial.length) {
    rows.push([null, 'Похожие названия (не автосовпадения)'])

    for (var p = 0; p < partial.length && p < 5; p++) {
      rows.push([partial[p].title, (partial[p].year || 'год не указан') + ' · ' + partial[p].match.score + ' / 100'])
    }
  }

  rows.push([null, 'Что можно сделать'])
  rows.push(['Открытый каталог', 'Полнометражные фильмы в общественном достоянии доступны в каталоге TVSMART'])
  rows.push(['VK Видео', 'Вставить публичную ссылку vk.com/video — откроется официальный плеер'])
  rows.push(['Прямая ссылка', 'Если у вас есть собственный HTTPS-адрес MP4 или HLS'])
  rows.push(['Честно', 'TVSMART не подставляет фиктивные ссылки и не считает похожее название совпадением'])

  showInfo('TVSMART · источники не найдены', rows, [
    {
      name: 'Обновить поиск',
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
      name: 'VK Видео',
      onSelect: function () {
        closeModal()
        openVkUrl()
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
    var qualities = catalogQualities(item)

    if (item.year) subtitle.push(item.year)
    if (item.runtime) subtitle.push(util.humanDuration(item.runtime))
    if (item.type === 'short') subtitle.push('короткометражка')
    if (qualities.length) subtitle.push(qualities.join('/'))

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
      ? 'Источник: GitHub Pages · schema ' + state.schema + ' · ' + state.count + ' фильмов'
      : 'Встроенная копия · ' + state.count + ' фильмов' + (state.error ? ' · ' + state.error : ''),
    action: 'refresh'
  })
  items.push({ title: 'VK Видео по ссылке', action: 'vk' })
  items.push({ title: 'RUTUBE по ссылке', action: 'rutube' })
  items.push({ title: 'Прямая ссылка', action: 'direct' })
  items.push({ title: 'Настройки', action: 'settings' })
  items.push({ title: 'Диагностика', action: 'diag' })
  items.push({ title: 'Закрыть', action: 'close' })

  showSelect('TVSMART · Открытый каталог', items, function (selected) {
    if (selected.item) return catalogItemMenu(selected.item)
    if (selected.action === 'refresh') return providers.refreshCatalog({ cache: false, force: true }).then(function (result) {
      notify(result.ok ? 'Каталог обновлён: ' + result.count + ' фильмов' : 'Каталог: ' + (result.error || 'встроенная копия'), result.ok ? 'success' : 'error')

      return catalogMenu()
    })
    if (selected.action === 'vk') return openVkUrl()
    if (selected.action === 'rutube') return openRutubeUrl()
    if (selected.action === 'direct') return openDirect()
    if (selected.action === 'settings') return openQuickSettings()
    if (selected.action === 'diag') return openDiagnostics()
    return true
  }, function () {
    player.cancelAll()
  })
}

function catalogQualities(item) {
  var sources = item.sources || []
  var seen = {}
  var list = []

  for (var i = 0; i < sources.length; i++) {
    var label = sources[i].quality || ''

    if (!label || seen[label]) continue

    seen[label] = true
    list.push(label)
  }

  return list
}

function catalogItemMenu(item) {
  var history = historyForItem(item)
  var items = []
  var qualities = catalogQualities(item)

  if (history) {
    items.push({ title: 'Продолжить просмотр', subtitle: player.resumeLabel(history), action: 'continue' })
  }

  items.push({ title: history ? 'Смотреть с начала' : 'Смотреть', subtitle: 'Лучший источник', action: 'watch' })
  items.push({ title: 'Качество', subtitle: qualities.length ? qualities.join(' / ') : 'одно качество', action: 'quality' })
  items.push({ title: 'Информация', subtitle: item.license || 'лицензия не указана', action: 'info' })
  items.push({ title: 'Другие варианты', action: 'variants' })
  items.push({ title: 'Назад', action: 'back' })

  showSelect('TVSMART · ' + item.title, items, function (selected) {
    if (selected.action === 'info') return showCatalogInfo(item)
    if (selected.action === 'back') return catalogMenu()

    notify('TVSMART: готовлю поток…')

    activeToken = player.nextGeneration()

    var token = activeToken

    providers.resolveItem(item).then(function (result) {
      if (!player.isCurrent(token)) return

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
            subtitle: groups[i].stream.providerName + ' · ' + groups[i].stream.voice + ' · ' + modeLabel(groups[i].stream),
            stream: groups[i].stream
          })
        }

        list.push({ title: 'Назад', stream: null })

        showSelect('TVSMART · качество', list, function (choice) {
          if (!choice.stream) return true

          return player.open(item, choice.stream, { streams: result.streams, card: null, resume: true, token: token })
        })

        return
      }

      if (selected.action === 'variants') {
        var sorted = rankedStreams(result.streams, item, null)
        var variants = []

        for (var j = 0; j < sorted.length; j++) {
          variants.push({
            title: (sorted[j].quality || 'auto') + ' · ' + sorted[j].providerName,
            subtitle: sorted[j].voice + ' · ' + modeLabel(sorted[j]) + ' · оценка ' + sorted[j].rank.percent + '%',
            stream: sorted[j]
          })
        }

        variants.push({ title: 'Назад', stream: null })

        showSelect('TVSMART · варианты', variants, function (choice) {
          if (!choice.stream) return true

          return player.open(item, choice.stream, { streams: result.streams, card: null, resume: true, token: token })
        })

        return
      }

      var best = rankedStreams(result.streams, item, null)[0]

      player.open(item, best, {
        streams: result.streams,
        card: null,
        resume: selected.action === 'continue',
        token: token
      })
    })
  }, function () {
    player.cancelAll()
  })
}

function showCatalogInfo(item) {
  var source = (item.sources && item.sources[0]) || {}
  var qualities = catalogQualities(item)

  var rows = [
    ['Название', item.title],
    ['Оригинальное название', item.original_title || item.title],
    ['Год', item.year || 'Нет данных'],
    ['Длительность', item.runtime ? util.humanDuration(item.runtime) : 'Нет данных'],
    ['Тип', item.type === 'short' ? 'Короткометражка' : 'Полнометражный фильм'],
    ['Качества', qualities.length ? qualities.join(', ') : 'Нет данных'],
    ['Автор', source.author || 'Нет данных'],
    ['Лицензия', source.license ? source.license + ' · ' + source.license_url : 'Нет данных'],
    ['Страница источника', source.page_url || 'Нет данных'],
    ['Провайдер', source.provider || 'Нет данных'],
    ['Режим', source.playback_mode || 'Нет данных'],
    ['Монетизация', source.monetization ? 'разрешена' : 'запрещена'],
    ['Жанры', item.genres && item.genres.length ? item.genres.join(', ') : 'Нет данных'],
    ['Описание', item.description || 'Нет данных'],
    ['Источников', String((item.sources || []).length)]
  ]

  showInfo('TVSMART · ' + item.title, rows)
}

/* ------------------------------------------------------------------ */
/* VK manual URL                                                      */
/* ------------------------------------------------------------------ */

function openVkUrl() {
  if (!lampaInput.supported()) {
    notify('Клавиатура Lampa недоступна: ни Lampa.Input, ни Lampa.Input.edit', 'error')
    return
  }

  var opened = lampaInput.open({
    value: store.vkUrl(),
    title: 'Ссылка VK Видео',
    onSearch: function (value) {
      var url = String(value || '').replace(/^\s+|\s+$/g, '')

      store.setField(store.SETTINGS.vkUrl, url)

      if (!url) {
        notify('Ссылка не сохранена: пустая строка')
        return
      }

      var vkUrl = require('./core/vk-url')
      var parsed = vkUrl.parse(url)

      if (!parsed) {
        showInfo('TVSMART · VK Видео', [
          ['Ссылка', url],
          ['Результат', 'Не удалось разобрать публичный адрес VK'],
          ['Поддерживается', 'https://vk.com/video-1_2 · https://vkvideo.ru/video-1_2 · video_ext.php?oid=…&id=…'],
          ['Почему', 'TVSMART использует только официальные публичные адреса и официальный embed-плеер']
        ])

        return
      }

      vkMenu(parsed, url)
    },
    onBack: function () {
      openCardMenuSafe()
    }
  })

  if (!opened) notify('Не удалось открыть клавиатуру Lampa', 'error')
}

function vkMenu(parsed, original) {
  var items = [
    {
      title: 'Смотреть в плеере VK',
      subtitle: 'Официальный embed-плеер · ' + parsed.owner_id + '_' + parsed.video_id,
      action: 'embed'
    },
    {
      title: 'Открыть страницу VK',
      subtitle: 'Официальная страница видеозаписи',
      action: 'external'
    },
    {
      title: 'Сведения',
      subtitle: 'Режим, домен, что именно откроется',
      action: 'info'
    },
    { title: 'Изменить ссылку', action: 'edit' },
    { title: 'Назад', action: 'back' }
  ]

  showSelect('TVSMART · VK Видео', items, function (selected) {
    var item = providers.vk.itemFromUrl(original)

    if (selected.action === 'edit') return openVkUrl()
    if (selected.action === 'back') return openCardMenuSafe()
    if (!item) return notify('VK: ссылка не разобрана', 'error')

    if (selected.action === 'info') {
      return showInfo('TVSMART · VK Видео', [
        ['Владелец', String(parsed.owner_id)],
        ['Видео', String(parsed.video_id)],
        ['Режим', 'vk_embed (официальный плеер)'],
        ['Embed', parsed.embed_url],
        ['Страница', parsed.page_url],
        ['Честно', 'TVSMART не конструирует прямые MP4-ссылки VK и не обходит авторизацию']
      ])
    }

    activeToken = player.nextGeneration()

    var token = activeToken

    if (selected.action === 'external') {
      return player.open(item, {
        id: 'vk-external-' + parsed.owner_id + '-' + parsed.video_id,
        provider: 'vk',
        providerName: 'VK Видео',
        embedUrl: '',
        pageUrl: parsed.page_url,
        type: 'embed',
        quality: 'auto',
        voice: 'Оригинал',
        playbackMode: 'external',
        external: true,
        ads: false
      }, { resume: false, token: token })
    }

    providers.vk.getStreams(item).then(function (streams) {
      if (!streams.length) {
        notify('VK: поток не получен', 'error')
        return
      }

      player.open(item, streams[0], { streams: streams, resume: false, token: token })
    })

    return true
  }, function () {
    player.cancelAll()
  })
}

function openCardMenuSafe() {
  notify('Откройте TVSMART из карточки фильма или через каталог')
}

/* ------------------------------------------------------------------ */
/* RUTUBE manual URL                                                  */
/* ------------------------------------------------------------------ */

function openRutubeUrl() {
  if (!lampaInput.supported()) {
    notify('Клавиатура Lampa недоступна: ни Lampa.Input, ни Lampa.Input.edit', 'error')
    return
  }

  var opened = lampaInput.open({
    value: '',
    title: 'Ссылка RUTUBE',
    onSearch: function (value) {
      var url = String(value || '').replace(/^\s+|\s+$/g, '')

      if (!url) {
        notify('Ссылка не сохранена: пустая строка')
        return
      }

      var rutubeUrl = require('./core/rutube-url')
      var parsed = rutubeUrl.parse(url)

      if (!parsed) {
        showInfo('TVSMART · RUTUBE', [
          ['Ссылка', url],
          ['Результат', 'Не удалось разобрать публичный адрес RUTUBE'],
          ['Поддерживается', 'https://rutube.ru/video/<32 hex>/ · https://rutube.ru/play/embed/<32 hex>'],
          ['Почему', 'TVSMART открывает только официальный плеер RUTUBE и не извлекает закрытые видеопотоки']
        ])

        return
      }

      rutubeMenu(parsed, url)
    },
    onBack: function () {
      openCardMenuSafe()
    }
  })

  if (!opened) notify('Не удалось открыть клавиатуру Lampa', 'error')
}

function rutubeMenu(parsed, original) {
  var items = [
    {
      title: 'Смотреть в плеере RUTUBE',
      subtitle: 'Официальный iframe · ' + parsed.video_id,
      action: 'embed'
    },
    {
      title: 'Открыть страницу RUTUBE',
      subtitle: 'Официальная страница видеозаписи',
      action: 'external'
    },
    {
      title: 'Сведения',
      subtitle: 'Режим, домен, что именно откроется',
      action: 'info'
    },
    { title: 'Изменить ссылку', action: 'edit' },
    { title: 'Назад', action: 'back' }
  ]

  showSelect('TVSMART · RUTUBE', items, function (selected) {
    var item = providers.rutube.itemFromUrl(original)

    if (selected.action === 'edit') return openRutubeUrl()
    if (selected.action === 'back') return openCardMenuSafe()
    if (!item) return notify('RUTUBE: ссылка не разобрана', 'error')

    if (selected.action === 'info') {
      return showInfo('TVSMART · RUTUBE', [
        ['Видео', parsed.video_id],
        ['Режим', 'rutube_embed (официальный плеер)'],
        ['Embed', parsed.embed_url],
        ['Страница', parsed.page_url],
        ['Реклама', 'Реклама RUTUBE показывается как есть и не является доходом TVSMART'],
        ['Честно', 'TVSMART не извлекает закрытые видеопотоки и не обходит авторизацию']
      ])
    }

    activeToken = player.nextGeneration()

    var token = activeToken

    if (selected.action === 'external') {
      return player.open(item, {
        id: 'rutube-external-' + parsed.video_id,
        provider: 'rutube',
        providerName: 'RUTUBE',
        embedUrl: '',
        pageUrl: parsed.page_url,
        type: 'embed',
        quality: 'auto',
        voice: 'Оригинал',
        playbackMode: 'external',
        external: true,
        ads: true
      }, { resume: false, token: token })
    }

    providers.rutube.getStreams(item).then(function (streams) {
      if (!streams.length) {
        notify('RUTUBE: поток не получен', 'error')
        return
      }

      var history = store.historyGet('rutube', item.id)
      var startTime = history ? history.position : 0

      player.open(item, streams[0], { streams: streams, resume: startTime > 5, token: token })
    })

    return true
  }, function () {
    player.cancelAll()
  })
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
  if (!lampaInput.supported()) {
    notify('Клавиатура Lampa недоступна. Введите адрес в Настройки → TVSMART → Прямая ссылка', 'error')
    return
  }

  var opened = lampaInput.open({
    value: current || '',
    title: 'Прямая ссылка',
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

  if (!opened) notify('Не удалось открыть клавиатуру. Откройте Настройки → TVSMART → Прямая ссылка', 'error')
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

      activeToken = player.nextGeneration()

      player.open(item, sorted[0], { streams: streams, resume: false, token: activeToken })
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
      title: 'Показывать тестовые источники',
      subtitle: store.showTestSources() ? 'Включено: демо и архивные тесты участвуют в поиске' : 'Выключено: только реальные фильмы',
      action: 'tests'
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
    }
    if (item.action === 'progress') {
      store.setField(store.SETTINGS.saveProgress, !store.saveProgressEnabled())
      if (!store.saveProgressEnabled()) store.historyClear()
    }
    if (item.action === 'autocontinue') store.setField(store.SETTINGS.autoContinue, !store.autoContinueEnabled())
    if (item.action === 'saver') {
      store.setField(store.SETTINGS.dataSaver, !store.dataSaverEnabled())
      providers.clearCache()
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
      var p = ['auto', 'rutube', 'open', 'archive', 'demo']
      var pi = p.indexOf(store.preferredProvider())
      store.setField(store.SETTINGS.provider, p[(pi + 1) % p.length])
      providers.clearCache()
    }
    if (item.action === 'tests') {
      store.setField(store.SETTINGS.showTests, !store.showTestSources())
      providers.clearCache()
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
  var archive = providers.archiveState()
  var cacheStats = providers.cacheStats()
  var extensions = subtitleExtensions()

  rows.push([null, 'Плагин и платформа'])
  rows.push(['Версия TVSMART Online', VERSION])
  rows.push(['Версия Lampa', (window.Lampa && window.Lampa.Manifest && window.Lampa.Manifest.app_version) || 'Нет данных'])
  rows.push(['Цифровая версия Lampa', (window.Lampa && window.Lampa.Manifest && window.Lampa.Manifest.app_digital) || 'Нет данных'])
  rows.push(['Платформа', platformName()])
  rows.push(['Клавиатура Lampa', lampaInput.variant() === 'none' ? 'НЕДОСТУПНА' : lampaInput.variant()])
  rows.push(['DASH', require('./playback/router').dashSupported() ? 'поддерживается' : 'не поддерживается'])
  rows.push(['Плеер Lampa', state.ready ? 'доступен' : 'НЕДОСТУПЕН'])
  rows.push(['Embed-плеер', (state.embed || state.rutube) ? 'открыт' : 'закрыт'])
  rows.push(['Сессия воспроизведения', state.active
    ? state.session.title + ' · ' + state.session.provider + '/' + state.session.quality + ' · ' + util.hms(state.session.current)
    : 'нет'])

  rows.push([null, 'Каталог'])
  rows.push(['Источник', catalog.source === 'network' ? 'GitHub Pages' : 'встроенная копия'])
  rows.push(['Схема', 'v' + catalog.schema])
  rows.push(['Фильмов', String(catalog.count || 0)])
  rows.push(['Ошибок схемы', String((catalog.errors || []).length)])
  rows.push(['Последнее обновление', catalog.at || 'Нет данных'])
  rows.push(['Ошибка обновления', catalog.error || 'нет'])

  rows.push([null, 'Internet Archive'])
  rows.push(['Проверено фильмов', String(archive.films || 0) + ' из ' + archive.curated])
  rows.push(['Проверено в', archive.at || 'Нет данных'])
  rows.push(['Ошибка', archive.error || 'нет'])

  rows.push([null, 'VK Видео'])
  rows.push(['Каталог VK', 'отключён: официальная API требует пользовательский токен'])
  rows.push(['Ручная ссылка', store.vkUrl() ? util.hostOf(store.vkUrl()) : 'не задана'])
  rows.push(['Режим', 'vk_embed (официальный плеер)'])
  rows.push(['Прямой MP4', 'не запрашивается без официального API'])

  var rutube = providers.rutubeState()

  rows.push([null, 'RUTUBE'])
  rows.push(['Записей в каталоге', String(rutube.count)])
  rows.push(['Обновлён', rutube.updated || 'Нет данных'])
  rows.push(['Режим', 'rutube_embed (официальный плеер)'])
  rows.push(['Живой поиск', providers.rutubeLiveConfigured()
    ? 'Lampa.Reguest.native (официальный API, без сервера)'
    : 'только на платформах с Lampa.Reguest'])
  rows.push(['Реклама', 'показывается поставщиком; не доход TVSMART'])

  rows.push([null, 'Провайдеры'])
  var list = providers.all()

  for (var i = 0; i < list.length; i++) {
    var provider = list[i]
    var status = provider.status === 'ready'
      ? (providers.isUsable(provider) ? 'активен' : 'выключен')
      : (provider.status === 'requires' ? 'требует подключения' : 'не проверен')

    rows.push([provider.name, status + ' · ' + provider.description])
  }

  rows.push([null, 'Кеши'])
  rows.push(['Метаданные', String(cacheStats.metadata) + ' записей'])
  rows.push(['Источники', String(cacheStats.sources) + ' записей'])
  rows.push(['Поиск', String(cacheStats.search) + ' записей · поколение ' + cacheStats.generations.search])
  rows.push(['Потоки', String(cacheStats.streams) + ' записей'])
  rows.push(['Проверка источников', String(cacheStats.health) + ' записей'])
  rows.push(['HTTP', String(http.cacheSize()) + ' записей'])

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
  rows.push(['Последняя ошибка', error ? error.m + ' (' + error.t + ')' : 'Нет данных'])
  rows.push(['Расширения субтитров', extensions.length ? extensions.join(', ') : 'не обнаружены'])

  rows.push([null, 'Рейтинг источников'])
  rows.push(['Веса', '30% успех · 20% скорость · 20% озвучка · 15% качество · 10% без рекламы · 5% прошлый выбор'])

  return rows
}

function subtitleExtensions() {
  var found = []
  var names = ['ASS', 'SRT', 'VTT', 'SSA']

  for (var i = 0; i < names.length; i++) {
    var name = names[i]

    if (window.Lampa && window.Lampa.Subtitles && window.Lampa.Subtitles[name]) found.push(name)
  }

  return found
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
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: {
        name: store.SETTINGS.provider,
        type: 'select',
        values: { auto: 'Авто', archive: 'Internet Archive', open: 'Открытый каталог', demo: 'Демо' },
        default: 'auto'
      },
      field: { name: 'Провайдер по умолчанию', description: 'VK, прямая ссылка и Lampac подключаются отдельно' },
      onChange: function () {
        providers.clearCache()
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.direct, type: 'input', values: '', default: '', placeholder: 'https://example.com/video.mp4' },
      field: { name: 'Прямая ссылка', description: 'Только HTTPS: MP4, M3U8 или MPD' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.vkUrl, type: 'input', values: '', default: '', placeholder: 'https://vk.com/video-1_2' },
      field: { name: 'VK Видео: публичная ссылка', description: 'Официальный плеер VK; прямой MP4 не конструируется' }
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
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.lastSuccess, type: 'trigger', default: true },
      field: { name: 'Запускать последнюю успешную версию', description: 'Учитывать прошлый выбор в рейтинге (вес 5%)' },
      onChange: function () {
        providers.clearCache()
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
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart',
      param: { name: store.SETTINGS.timeout, type: 'input', values: '', default: '12', placeholder: '12' },
      field: { name: 'Таймаут запроса, секунды', description: 'От 4 до 60 секунд; по умолчанию 12' },
      onChange: function () {
        providers.clearCache()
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
  hookVkSource()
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

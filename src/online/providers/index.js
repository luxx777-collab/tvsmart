/**
 * TVSMART Online - provider registry and resolution pipeline.
 *
 * Only providers that are explicitly enabled and verified take part in a card
 * resolution. Lampac and the partner template stay visible in diagnostics but
 * never return data.
 *
 * Concurrency is limited to 2 parallel provider requests, every request has a
 * hard timeout, and cancellation tokens are passed down to the HTTP layer.
 *
 * Caching is delegated to core/cache.js which keeps metadata, search results
 * and resolved streams in separate buckets. A forced search invalidates the
 * search bucket, so "обновить поиск" really ignores the previous answer.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var cache = require('../core/cache')
var matcher = require('../core/matcher')
var common = require('./common')

var demo = require('./demo')
var catalog = require('./catalog')
var archive = require('./archive')
var vk = require('./vk')
var rutube = require('./rutube')
var direct = require('./direct')
var lampac = require('./lampac')
var partner = require('./partner')

var REGISTRY = [demo, catalog, archive, vk, rutube, direct, lampac, partner]

var SEARCH_TTL = 2 * 60 * 1000
var SEARCH_TTL_EMPTY = 5 * 60 * 1000

// How many confident matches may trigger an extra getStreams request. This is
// a budget for network checks only; all matches (and all partial candidates)
// are still reported, just not probed.
var MAX_STREAM_CANDIDATES = 8

/**
 * Series confidence for a card that has a year but the source does not
 * publish one. The title must match exactly; a known year on both sides must
 * not differ by more than one. This never turns a partial title into a match.
 */
function seriesVerdict(query, item, verdict) {
  if (verdict && (verdict.conflict || verdict.method === 'id-conflict')) return verdict
  if (verdict && verdict.confident) return verdict

  var wanted = []

  if (query.original_title) wanted.push(util.normalizeTitle(query.original_title))
  if (query.title) wanted.push(util.normalizeTitle(query.title))
  if (query.name) wanted.push(util.normalizeTitle(query.name))

  var names = matcher.titlesOf(item)
  var queryYear = parseInt(matcher.normalizeYear(query.year), 10) || 0
  var itemYear = parseInt(matcher.yearOf(item), 10) || 0

  if (queryYear && itemYear && Math.abs(queryYear - itemYear) > 1) return verdict

  for (var w = 0; w < wanted.length; w++) {
    if (!wanted[w]) continue

    for (var n = 0; n < names.length; n++) {
      if (util.normalizeTitle(names[n].text) !== wanted[w]) continue

      return {
        score: 88,
        method: 'series-title',
        confident: true,
        conflict: false,
        partial: false,
        reasons: ['название сериала совпало точно: "' + names[n].text + '"' +
          (itemYear ? ', год ' + itemYear : ', год в источнике не указан')]
      }
    }
  }

  return verdict
}

/**
 * Identity of one film across providers, used to merge duplicate confirmations.
 * An identifier wins; otherwise the title/year/type triple is used.
 */
function matchKeyOf(item) {
  if (!item) return ''

  if (item.imdb_id) return 'imdb:' + matcher.normalizeId(item.imdb_id, 'imdb')
  if (item.tmdb_id) return 'tmdb:' + matcher.normalizeId(item.tmdb_id, 'tmdb')
  if (item.kinopoisk_id) return 'kp:' + matcher.normalizeId(item.kinopoisk_id, 'kinopoisk')

  return [
    util.normalizeTitle(item.original_title || item.title || item.name),
    matcher.normalizeYear(item.year || item.release_date),
    item.type || 'movie'
  ].join('|')
}

function all() {
  return REGISTRY
}

function byId(id) {
  for (var i = 0; i < REGISTRY.length; i++) {
    if (REGISTRY[i].id === id) return REGISTRY[i]
  }

  return null
}

function isUsable(provider) {
  return !!(provider && provider.enabled !== false && provider.status !== 'requires' && provider.status !== 'unverified')
}

// Providers that own a real, self-contained catalogue of films/serials and can
// answer a card search without a token or a server. `diagnostic` providers are
// excluded from automatic card search by default (see isCatalogCapable).
var SEARCH_CAPABLE = {
  open: true,
  archive: true,
  rutube: true,
  vk: true
}

function isCatalogCapable(provider) {
  // `direct` never answers an automatic title search: it has no catalogue.
  // Demo and archive are diagnostic material: they stay usable for tests but
  // are not part of the default movie search unless the user enables test
  // sources, so a demo clip can never masquerade as a real film.
  if (!isUsable(provider)) return false
  if (provider.id === 'direct') return false

  if (provider.kind === 'demo' || provider.id === 'demo') return store.showTestSources()

  return SEARCH_CAPABLE[provider.id] === true
}

function allowed(provider) {
  var preferred = store.preferredProvider()

  if (preferred === 'auto' || !preferred) return isCatalogCapable(provider)

  return provider.id === preferred && isCatalogCapable(provider)
}

function active() {
  var list = []

  for (var i = 0; i < REGISTRY.length; i++) {
    if (allowed(REGISTRY[i])) list.push(REGISTRY[i])
  }

  return list
}

function withTimeout(promise, ms, label) {
  return common.timeout(promise, ms, label)
}

function requestTimeout(fallback) {
  try { return store.timeoutMs(fallback) }
  catch (e) { return fallback || 12000 }
}

/**
 * Pick the progress callbacks out of the options object. Missing callbacks are
 * simply not called, so a caller can subscribe to only what it needs.
 */
function events(options) {
  options = options || {}

  return {
    onProviderStart: options.onProviderStart,
    onProviderResult: options.onProviderResult,
    onProviderError: options.onProviderError,
    onProviderFound: options.onProviderFound,
    onSearchComplete: options.onSearchComplete,
    onCancel: options.onCancel
  }
}

/**
 * Flat list of everything found so far, in a stable order (provider order, then
 * provider's own order). Used for progressive UI: it only contains providers
 * that have already answered, so it never pretends a pending provider is empty.
 *
 * @param {Array} providers ordered provider list
 * @param {object} perProvider {providerId: [items]}
 * @returns {Array}
 */
function aggregateItems(providers, perProvider) {
  var items = []

  for (var i = 0; i < providers.length; i++) {
    var list = perProvider[providers[i].id]

    if (!util.isArray(list)) continue

    for (var j = 0; j < list.length; j++) items.push(list[j])
  }

  return items
}

/**
 * Run tasks with a concurrency limit. Never rejects: every result is described.
 *
 * `onSettle(index, result)` is called as soon as one task finishes, which is
 * what lets the UI show the first provider answer instead of waiting for the
 * slowest one (Этап 9).
 */
function limited(tasks, limit, onSettle) {
  return new Promise(function (resolve) {
    if (!tasks.length) {
      resolve([])
      return
    }

    var results = new Array(tasks.length)
    var next = 0
    var running = 0
    var finished = 0

    function launch() {
      if (next >= tasks.length) return

      var index = next++

      running++

      var started = util.now()
      var promise

      try {
        promise = tasks[index]()
      }
      catch (e) {
        promise = Promise.reject(e)
      }

      promise.then(function (value) {
        results[index] = {
          ok: true,
          value: value,
          ms: Math.round(util.now() - started)
        }
      }, function (error) {
        results[index] = {
          ok: false,
          error: error,
          ms: Math.round(util.now() - started)
        }
      }).then(function () {
        running--
        finished++

        if (util.isFunction(onSettle)) {
          try { onSettle(index, results[index]) }
          catch (e) { /* a listener must never break the pipeline */ }
        }

        if (finished >= tasks.length) resolve(results)
        else launch()
      })
    }

    while (running < limit && next < tasks.length) launch()
  })
}

function init() {
  var providers = active()

  var tasks = []

  for (var i = 0; i < providers.length; i++) {
    (function (provider) {
      tasks.push(function () {
        return withTimeout(provider.init(), 15000, provider.id).then(function () {
          return provider.id
        })
      })
    })(providers[i])
  }

  return limited(tasks, 2).then(function (results) {
    var failed = []

    for (var i = 0; i < results.length; i++) {
      if (!results[i].ok) failed.push(providers[i].id + ': ' + (results[i].error.message || results[i].error))
    }

    if (failed.length) store.diagPush('providers', 'инициализация: ' + failed.join('; '))

    return true
  })
}

function emptyResult(extra) {
  return util.assign({
    items: [],
    sources: [],
    streams: [],
    attempts: [],
    partial: []
  }, extra || {})
}

/**
 * Ask one provider for seasons / episodes / voices.
 *
 * Providers that genuinely have no such data return `[]`, and the caller must
 * treat that as "no data", not as "an empty season". A provider that throws is
 * reported with its error instead of an empty list so diagnostics never lie.
 *
 * @param {object} item normalised provider item
 * @param {object} options {season, token}
 * @returns {Promise<{seasons:Array, episodes:Array, voices:Array, errors:Array}>}
 */
function structureOf(item, options) {
  options = options || {}

  var provider = item && byId(item.provider)
  var result = { seasons: [], episodes: [], voices: [], errors: [] }

  if (!provider || !isUsable(provider)) {
    result.errors.push('Провайдер отключён: ' + ((item && item.provider) || '?'))
    return Promise.resolve(result)
  }

  var tasks = []

  if (util.isFunction(provider.getSeasons)) {
    tasks.push(withTimeout(provider.getSeasons(item, options), options.timeout || requestTimeout(10000), provider.name + ' seasons').then(function (seasons) {
      result.seasons = util.isArray(seasons) ? seasons : []
    }, function (error) {
      result.errors.push('сезоны: ' + (error.message || error))
    }))
  }

  if (util.isFunction(provider.getEpisodes)) {
    tasks.push(withTimeout(provider.getEpisodes(item, options.season || 0, options), options.timeout || requestTimeout(10000), provider.name + ' episodes').then(function (episodes) {
      result.episodes = util.isArray(episodes) ? episodes : []
    }, function (error) {
      result.errors.push('серии: ' + (error.message || error))
    }))
  }

  if (util.isFunction(provider.getVoices)) {
    tasks.push(withTimeout(provider.getVoices(item, options), options.timeout || requestTimeout(10000), provider.name + ' voices').then(function (voices) {
      result.voices = util.isArray(voices) ? voices : []
    }, function (error) {
      result.errors.push('озвучки: ' + (error.message || error))
    }))
  }

  return Promise.all(tasks).then(function () { return result })
}

function searchKey(query) {
  return [
    'search',
    util.normalizeTitle(query && (query.title || query.original_title || query.name)),
    matcher.normalizeYear(query && query.year),
    query && query.imdb_id || '',
    query && query.tmdb_id || '',
    query && query.kinopoisk_id || ''
  ].join('|')
}

function searchAll(query, options) {
  options = options || {}

  var key = searchKey(query)
  var cached = options.cache === false ? null : cache.get('search', key)

  if (cached && cached.value && !options.force) {
    store.diagPush('resolve', 'поиск из кеша: ' + (query.title || query.name || ''))

    return Promise.resolve(cached.value)
  }

  if (options.force === true) cache.invalidate('search')

  var providers = options.providers || active()
  var attempts = []
  var tasks = []
  var limit = options.concurrency || store.concurrency(store.lowPower() ? 2 : 3)
  var listeners = events(options)

  function emit(name) {
    if (!util.isFunction(listeners[name])) return

    try {
      listeners[name].apply(null, Array.prototype.slice.call(arguments, 1))
    }
    catch (e) { /* never let a UI listener break the search */ }
  }

  for (var i = 0; i < providers.length; i++) {
    (function (provider) {
      attempts.push({
        provider: provider.id,
        name: provider.name,
        phase: 'search',
        ok: false,
        found: 0,
        ms: 0,
        error: ''
      })

      var record = attempts[attempts.length - 1]
      var started = util.now()

      tasks.push(function () {
        emit('onProviderStart', provider)

        return withTimeout(provider.search(query, options), options.timeout || requestTimeout(10000), provider.name).then(function (items) {
          record.ok = true
          record.ms = Math.round(util.now() - started)
          record.found = util.isArray(items) ? items.length : 0

          emit('onProviderResult', provider, util.isArray(items) ? items : [], record)

          return { provider: provider, items: util.isArray(items) ? items : [] }
        })
      })
    })(providers[i])
  }

  var order = attempts.slice()
  var settled = {}
  var perProvider = {}

  return limited(tasks, limit, function (index, result) {
    var record = order[index]

    settled[record.provider] = true

    if (!result.ok) {
      record.error = result.error && result.error.message ? result.error.message : String(result.error)
      record.ms = result.ms

      emit('onProviderError', { id: record.provider, name: record.name }, record.error, record)
    }
    else {
      perProvider[record.provider] = result.value.items

      emit('onProviderFound', record, aggregateItems(providers, perProvider))
    }
  }).then(function (results) {
    var items = []

    for (var i = 0; i < results.length; i++) {
      var record = order[i]

      if (results[i].ok) {
        var value = results[i].value

        for (var j = 0; j < value.items.length; j++) {
          value.items[j].provider = value.provider.id
          value.items[j].providerName = value.provider.name
          items.push(value.items[j])
        }
      }
      else if (!record.error) {
        record.error = results[i].error && results[i].error.message ? results[i].error.message : String(results[i].error)
        record.ms = results[i].ms
      }
    }

    // Manual (partial) matches come from the open catalog: they are offered to
    // the user, never auto-played.
    var partial = []

    if (util.isFunction(catalog.searchManual)) {
      try {
        var manual = catalog.searchManual(query)

        for (var m = 0; m < manual.length; m++) partial.push(manual[m])
      }
      catch (e) { /* ignore */ }
    }

    var result = { items: items, attempts: attempts, partial: partial }

    cache.set('search', key, result, { ttl: items.length || partial.length ? SEARCH_TTL : SEARCH_TTL_EMPTY })

    store.setAttempts(attempts)
    emit('onSearchComplete', result)

    return result
  })
}

function streamsForItem(item, options) {
  options = options || {}

  var provider = byId(item.provider)

  if (!provider || !isUsable(provider)) {
    return Promise.resolve({
      streams: [],
      attempt: {
        provider: item.provider,
        name: item.providerName || item.provider,
        phase: 'streams',
        ok: false,
        found: 0,
        ms: 0,
        error: 'Провайдер отключён'
      }
    })
  }

  var started = util.now()

  return withTimeout(provider.getStreams(item, options), options.timeout || requestTimeout(12000), provider.name).then(function (streams) {
    var list = common.dedupe(util.isArray(streams) ? streams : [])

    return {
      streams: list,
      attempt: {
        provider: provider.id,
        name: provider.name,
        phase: 'streams',
        ok: true,
        found: list.length,
        ms: Math.round(util.now() - started),
        error: ''
      }
    }
  }).catch(function (error) {
    return {
      streams: [],
      attempt: {
        provider: provider.id,
        name: provider.name,
        phase: 'streams',
        ok: false,
        found: 0,
        ms: Math.round(util.now() - started),
        error: error.message || String(error)
      }
    }
  })
}

function resolveCard(card, options) {
  options = options || {}

  if (!card) return Promise.resolve(emptyResult({ error: 'Нет карточки фильма' }))

  var query = {
    title: card.title || card.name || '',
    original_title: card.original_title || card.original_name || '',
    name: card.name || '',
    year: String(card.release_date || card.first_air_date || card.year || '').slice(0, 4),
    imdb_id: card.imdb_id || '',
    tmdb_id: card.tmdb_id || '',
    kinopoisk_id: card.kinopoisk_id || ''
  }

  return searchAll(query, options).then(function (found) {
    var attempts = found.attempts.slice()

    // Only confident matches reach playback. Partial ones are shown as a
    // manual choice in the card menu.
    //
    // Order matters: normalise, score, drop duplicates and sort FIRST; only
    // then decide which items are worth an extra stream request. Truncating the
    // raw provider answer before matching used to hide the correct film when a
    // provider returned several look-alikes.
    var matches = []
    var seen = {}

    for (var i = 0; i < found.items.length; i++) {
      var item = found.items[i]
      var verdict = matcher.match(query, item)

      // A series without a published year would fail the generic "year unknown"
      // penalty even when its title is an exact match. The provider already
      // applied its own strict series rule; here the registry only re-checks
      // that the title is exact and the year does not conflict.
      if (!verdict.confident && (item.type === 'serial' || item.type === 'series')) {
        verdict = seriesVerdict(query, item, verdict)
      }

      if (!verdict.confident) continue

      var key = matchKeyOf(item)

      if (seen[key]) {
        // Same film from several providers: keep the better-scored entry but
        // remember that a second provider also confirmed it.
        var kept = matches[seen[key]]

        kept.providerCount = (kept.providerCount || 1) + 1
        kept.confirmedBy = (kept.confirmedBy || []).concat([item.provider])

        continue
      }

      item.match = { score: verdict.score, method: verdict.method, reasons: verdict.reasons }
      item.providerCount = 1
      item.confirmedBy = [item.provider]

      seen[key] = matches.length
      matches.push(item)
    }

    matches.sort(function (a, b) {
      if (b.match.score !== a.match.score) return b.match.score - a.match.score

      // A provider that already carries stream coordinates is cheaper to play.
      var sa = a.sources && a.sources.length ? 1 : 0
      var sb = b.sources && b.sources.length ? 1 : 0

      return sb - sa
    })

    // A provider answer is a candidate list, not a guarantee. Only the
    // strongest few need an extra stream request; the rest stay visible in
    // diagnostics but do not delay playback.
    var items = matches.slice(0, MAX_STREAM_CANDIDATES)
    var tasks = []

    for (var j = 0; j < items.length; j++) {
      (function (item) {
        tasks.push(function () {
          return streamsForItem(item, options).then(function (result) {
            attempts.push(result.attempt)

            return { item: item, streams: result.streams }
          })
        })
      })(items[j])
    }

    return limited(tasks, 2).then(function (results) {
      var streams = []
      var sources = []

      for (var k = 0; k < results.length; k++) {
        if (!results[k].ok) continue

        var value = results[k].value

        if (value.streams.length) sources.push(value.item)

        for (var l = 0; l < value.streams.length; l++) streams.push(value.streams[l])
      }

      var result = {
        items: found.items,
        sources: sources,
        streams: common.dedupe(streams),
        attempts: attempts,
        partial: found.partial || [],
        cached: false,
        query: query
      }

      if (!result.streams.length) {
        result.error = found.partial && found.partial.length
          ? 'Точного совпадения нет. Возможные варианты показаны отдельно — их можно выбрать вручную.'
          : (found.items.length
            ? 'Совпадение не подтверждено по названию и году'
            : 'Ни один провайдер не нашёл этот фильм')
      }

      store.setAttempts(attempts)

      return result
    })
  }).catch(function (error) {
    store.diagPush('error', 'разрешение источника: ' + (error.message || error))

    return emptyResult({
      attempts: store.attempts() ? store.attempts().list : [],
      error: error.message || String(error)
    })
  })
}

function resolveItem(item, options) {
  return streamsForItem(item, options || {}).then(function (result) {
    return {
      streams: result.streams,
      attempts: [result.attempt],
      item: item,
      error: result.streams.length ? '' : (result.attempt.error || 'Провайдер не вернул потоков')
    }
  })
}

function health() {
  var providers = active().concat([lampac, vk, rutube])

  var tasks = []

  for (var i = 0; i < providers.length; i++) {
    (function (provider) {
      tasks.push(function () {
        return withTimeout(provider.healthCheck(), 9000, provider.name)
      })
    })(providers[i])
  }

  return limited(tasks, 2).then(function (results) {
    var list = []

    for (var j = 0; j < providers.length; j++) {
      var provider = providers[j]
      var result = results[j]

      list.push({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        enabled: isUsable(provider),
        status: provider.status,
        ok: !!(result.ok && result.value && result.value.ok),
        detail: result.ok
          ? (result.value && result.value.detail) || ''
          : ('Ошибка проверки: ' + (result.error && result.error.message ? result.error.message : result.error)),
        ms: result.ms
      })
    }

    store.diagPush('health', list.map(function (item) {
      return item.id + ': ' + (item.ok ? 'ok' : 'fail')
    }).join(', '))

    return list
  })
}

function clearCache() {
  cache.clear()
}

function invalidateSearch() {
  cache.invalidate('search')
}

function catalogList() {
  return catalog.list()
}

function catalogState() {
  return catalog.state()
}

function refreshCatalog(options) {
  return catalog.refresh(options || {})
}

function archiveList() {
  return archive.list()
}

function archiveState() {
  return archive.state()
}

function vkGroups() {
  return vk.groups()
}

module.exports = {
  all: all,
  active: active,
  byId: byId,
  isUsable: isUsable,
  init: init,
  searchAll: searchAll,
  streamsForItem: streamsForItem,
  structureOf: structureOf,
  resolveCard: resolveCard,
  resolveItem: resolveItem,
  health: health,
  clearCache: clearCache,
  invalidateSearch: invalidateSearch,
  catalogList: catalogList,
  catalogState: catalogState,
  refreshCatalog: refreshCatalog,
  archiveList: archiveList,
  archiveState: archiveState,
  vkGroups: vkGroups,
  rutubeList: function () { return rutube.list() },
  rutubeState: function () { return rutube.catalogState() },
  rutubeLiveConfigured: function () { return rutube.liveConfigured() },
  cacheStats: cache.stats,
  direct: direct,
  catalog: catalog,
  archive: archive,
  vk: vk,
  rutube: rutube,
  demo: demo,
  lampac: lampac,
  partner: partner
}

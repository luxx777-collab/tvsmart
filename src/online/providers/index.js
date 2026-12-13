/**
 * TVSMART Online - provider registry and resolution pipeline.
 *
 * Only providers that are explicitly enabled and verified take part in a card
 * resolution. Lampac and the partner template stay visible in diagnostics but
 * never return data.
 *
 * Concurrency is limited to 2 parallel provider requests, every request has a
 * hard timeout, and cancellation tokens are passed down to the HTTP layer.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var common = require('./common')

var demo = require('./demo')
var catalog = require('./catalog')
var direct = require('./direct')
var lampac = require('./lampac')
var partner = require('./partner')

var REGISTRY = [demo, catalog, direct, lampac, partner]

var cache = {}
var CACHE_TTL = 2 * 60 * 1000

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

function isCatalogCapable(provider) {
  return isUsable(provider) && provider.id !== 'direct'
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
 * Run tasks with a concurrency limit. Never rejects: every result is described.
 */
function limited(tasks, limit) {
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
        return withTimeout(provider.init(), 8000, provider.id).then(function () {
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
    streams: [],
    attempts: []
  }, extra || {})
}

function searchAll(query, options) {
  options = options || {}

  var providers = options.providers || active()
  var attempts = []
  var tasks = []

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
        return withTimeout(provider.search(query, options), options.timeout || requestTimeout(10000), provider.name).then(function (items) {
          record.ok = true
          record.ms = Math.round(util.now() - started)
          record.found = util.isArray(items) ? items.length : 0

          return { provider: provider, items: util.isArray(items) ? items : [] }
        })
      })
    })(providers[i])
  }

  var order = attempts.slice()

  return limited(tasks, 2).then(function (results) {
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
      else {
        record.error = results[i].error && results[i].error.message ? results[i].error.message : String(results[i].error)
        record.ms = results[i].ms
      }
    }

    store.setAttempts(attempts)

    return { items: items, attempts: attempts }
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

function cacheKey(card) {
  return [
    'resolve',
    util.normalizeTitle(card && (card.title || card.name || card.original_title || card.original_name)),
    card && (card.release_date || card.first_air_date || card.year) || '',
    store.preferredProvider(),
    card && card.id || ''
  ].join('|')
}

function fromCache(key) {
  var entry = cache[key]

  if (!entry) return null
  if (entry.expires < Date.now()) {
    delete cache[key]
    return null
  }

  return entry.value
}

function toCache(key, value) {
  cache[key] = { expires: Date.now() + CACHE_TTL, value: value }

  var keys = []

  for (var k in cache) {
    if (Object.prototype.hasOwnProperty.call(cache, k)) keys.push(k)
  }

  while (keys.length > 20) delete cache[keys.shift()]
}

function resolveCard(card, options) {
  options = options || {}

  if (!card) return Promise.resolve(emptyResult({ error: 'Нет карточки фильма' }))

  var key = cacheKey(card)
  var cached = options.cache === false ? null : fromCache(key)

  if (cached) {
    store.diagPush('resolve', 'из кеша: ' + (card.title || card.name || card.id))

    return Promise.resolve(util.assign({}, cached, { cached: true }))
  }

  var query = {
    title: card.title || card.name || '',
    original_title: card.original_title || card.original_name || '',
    name: card.name || '',
    year: String(card.release_date || card.first_air_date || card.year || '').slice(0, 4),
    imdb_id: card.imdb_id || '',
    kinopoisk_id: card.kinopoisk_id || ''
  }

  return searchAll(query, options).then(function (found) {
    var attempts = found.attempts.slice()
    var items = found.items.slice(0, 6)
    var tasks = []

    for (var i = 0; i < items.length; i++) {
      (function (item) {
        tasks.push(function () {
          return streamsForItem(item, options).then(function (result) {
            attempts.push(result.attempt)

            return { item: item, streams: result.streams }
          })
        })
      })(items[i])
    }

    return limited(tasks, 2).then(function (results) {
      var streams = []
      var sources = []

      for (var j = 0; j < results.length; j++) {
        if (!results[j].ok) continue

        var value = results[j].value

        if (value.streams.length) sources.push(value.item)

        for (var k = 0; k < value.streams.length; k++) streams.push(value.streams[k])
      }

      var result = {
        items: found.items,
        sources: sources,
        streams: common.dedupe(streams),
        attempts: attempts,
        cached: false
      }

      if (!result.streams.length && !result.error) {
        result.error = found.items.length
          ? 'Источники найдены, но ни один провайдер не вернул рабочий поток'
          : 'Ни один провайдер не нашёл этот фильм'
      }

      toCache(key, result)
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
  var providers = active().concat([lampac])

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
  cache = {}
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

module.exports = {
  all: all,
  active: active,
  byId: byId,
  isUsable: isUsable,
  init: init,
  searchAll: searchAll,
  streamsForItem: streamsForItem,
  resolveCard: resolveCard,
  resolveItem: resolveItem,
  health: health,
  clearCache: clearCache,
  catalogList: catalogList,
  catalogState: catalogState,
  refreshCatalog: refreshCatalog,
  direct: direct,
  catalog: catalog,
  demo: demo,
  lampac: lampac,
  partner: partner
}

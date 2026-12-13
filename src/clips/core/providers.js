/**
 * TVSMART Clips - провайдеры.
 *
 * builtin  - нейтральный каталог из data/clips-demo.json (встроен в бандл и
 *            обновляется с GitHub Pages);
 * direct   - пользовательский HTTPS-адрес (режим прямой выдачи);
 * local    - заготовка для домашней медиатеки владельца, выключена, пока не
 *            задан адрес и не подтверждён контракт;
 * partner  - шаблон партнёрского адаптера, выключен до письменного разрешения.
 *
 * Требование v2: неизвестный поставщик и неизвестный статус прав отклоняются
 * до загрузки постера. Поэтому решимость принимает core/policy.js.
 */
'use strict'

var util = require('../core/util')
var http = require('../core/http')
var policy = require('../core/policy')
var store = require('../core/store')
var BUNDLED = require('../../../data/clips-demo.json')

var REMOTE = 'https://luxx777-collab.github.io/tvsmart/data/clips-demo.json'
var CACHE_MS = 5 * 60 * 1000

function nowMs() { return Date.now() }

/* ------------------------------------------------------------------ */
/* builtin                                                            */
/* ------------------------------------------------------------------ */

var catalog = {
  id: 'builtin',
  name: 'Встроенный каталог',
  description: 'Нейтральные открытые ролики TVSMART',
  enabled: true,
  status: 'ready',
  origin: 'bundled',
  fetchedAt: 0,
  error: '',
  cache: null
}

function bundledItems() {
  return (BUNDLED && BUNDLED.items) || []
}

function accepted(list) {
  return policy.filter(list)
}

function catalogItems() {
  if (catalog.cache) return catalog.cache

  var result = accepted(bundledItems())

  catalog.cache = result.items

  return result.items
}

function refresh(timeout) {
  return http.get(REMOTE, { timeout: timeout || 8000 }).then(function (response) {
    var data = null

    try { data = JSON.parse(response.text || response.data) }
    catch (e) { throw new Error('Каталог не является JSON') }

    if (!data || !util.isArray(data.items) || !data.items.length) {
      throw new Error('Каталог пуст или повреждён')
    }

    catalog.cache = accepted(data.items).items
    catalog.origin = 'network'
    catalog.fetchedAt = nowMs()
    catalog.error = ''

    return catalog.cache
  }).catch(function (e) {
    catalog.origin = 'bundled'
    catalog.error = e.message || String(e)
    catalog.cache = null

    return catalogItems()
  })
}

function catalogSearch(query) {
  var raw = util.isObject(query) ? query.query : query
  var needle = util.normalizeTitle(raw)
  var list = catalogItems()

  if (!needle) return list.slice()

  var found = []

  for (var i = 0; i < list.length; i++) {
    var haystack = util.normalizeTitle([list[i].title, list[i].category].join(' '))

    if (haystack.indexOf(needle) > -1) found.push(list[i])
  }

  return found
}

function catalogCategories() {
  var list = catalogItems()
  var seen = {}
  var result = []

  for (var i = 0; i < list.length; i++) {
    var name = list[i].category || 'Другое'

    if (seen[name]) continue

    seen[name] = true
    result.push(name)
  }

  result.sort()

  return result
}

/* ------------------------------------------------------------------ */
/* direct                                                             */
/* ------------------------------------------------------------------ */

function hash(value) {
  var h = 5381
  var text = String(value || '')

  for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0

  return h.toString(36)
}

function directEntry(url) {
  url = String(url || '').replace(/^\s+|\s+$/g, '')

  var format = util.guessType(url)

  return policy.normalize({
    providerId: 'direct',
    id: 'direct-' + hash(url),
    title: util.titleFromUrl(url),
    kind: 'clip',
    category: 'Своя ссылка',
    restricted: false,
    durationSec: 0,
    poster: '',
    sourcePage: url,
    rights: { status: 'user-supplied', commercial: false, validUntil: null },
    playback: { mode: 'direct', format: format, url: url },
    ads: { owner: 'none', placements: [] }
  })
}

/* ------------------------------------------------------------------ */
/* local / partner stubs                                              */
/* ------------------------------------------------------------------ */

var local = {
  id: 'local',
  name: 'Домашняя медиатека',
  description: 'Собственный сервер владельца (не подключён)',
  enabled: false,
  status: 'requires'
}

var partner = {
  id: 'partner',
  name: 'Партнёрский адаптер',
  description: 'Шаблон без секретов и без данных (не подключён)',
  enabled: false,
  status: 'requires'
}

function unavailable(name) {
  var e = new Error(name + ': адаптер отключён до подтверждения контракта API')

  e.code = 'unverified'

  return Promise.reject(e)
}

var PROVIDERS = [
  { meta: catalog, list: catalogSearch, categories: catalogCategories, refresh: refresh },
  { meta: local, list: function () { return [] }, categories: function () { return [] } },
  { meta: partner, list: function () { return [] }, categories: function () { return [] } }
]

function all() {
  return PROVIDERS
}

function byId(id) {
  for (var i = 0; i < PROVIDERS.length; i++) {
    if (PROVIDERS[i].meta.id === id) return PROVIDERS[i]
  }

  return null
}

module.exports = {
  REMOTE: REMOTE,
  CACHE_MS: CACHE_MS,
  all: all,
  byId: byId,
  catalog: catalog,
  catalogItems: catalogItems,
  catalogSearch: catalogSearch,
  catalogCategories: catalogCategories,
  refresh: refresh,
  directEntry: directEntry,
  local: local,
  partner: partner,
  unavailable: unavailable
}

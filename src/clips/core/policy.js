/**
 * TVSMART Clips - реестр записей и политика допуска.
 *
 * Правило простое: запись попадает в выдачу, только если её формат и URL
 * прошли проверку. Неизвестный url, javascript:, data:, http:// и записи с
 * неизвестным статусом прав отклоняются ДО обращения к сети. Отклонённые
 * записи попадают в отчёт (для диагностики), а не в интерфейс.
 */
'use strict'

var util = require('../core/util')

var FORMATS = { mp4: true, hls: true, dash: true }
var MODES = { direct: true }

function isSafeUrl(url) {
  return util.isHttps(url)
}

function normalize(item, providerId) {
  if (!util.isObject(item)) return null
  if (!item.id || !item.title) return null

  var playback = util.isObject(item.playback) ? item.playback : {}
  var rights = util.isObject(item.rights) ? item.rights : {}
  var ads = util.isObject(item.ads) ? item.ads : {}

  return {
    providerId: String(item.providerId || providerId || 'builtin'),
    id: String(item.id),
    title: String(item.title),
    kind: String(item.kind || 'clip'),
    category: String(item.category || 'Другое'),
    restricted: item.restricted === true,
    durationSec: Number(item.durationSec) || 0,
    poster: isSafeUrl(item.poster) ? String(item.poster) : '',
    sourcePage: isSafeUrl(item.sourcePage) ? String(item.sourcePage) : '',
    rights: {
      status: String(rights.status || 'unknown'),
      commercial: rights.commercial === true,
      validUntil: rights.validUntil || null
    },
    playback: {
      mode: String(playback.mode || 'unavailable'),
      format: String(playback.format || ''),
      url: String(playback.url || '')
    },
    ads: {
      owner: String(ads.owner || 'none'),
      placements: util.isArray(ads.placements) ? ads.placements : []
    }
  }
}

/**
 * Решение о допуске. Возвращает {ok, reason}.
 * Никаких сетевых запросов: только проверка полей.
 */
function decide(entry, now) {
  if (!entry) return { ok: false, reason: 'пустая запись' }

  if (entry.restricted) return { ok: false, reason: 'запись помечена как restricted' }

  if (!entry.rights || entry.rights.status === 'unknown') {
    return { ok: false, reason: 'статус прав неизвестен' }
  }

  if (!MODES[entry.playback.mode]) {
    return { ok: false, reason: 'режим выдачи не поддержан: ' + entry.playback.mode }
  }

  if (!FORMATS[entry.playback.format]) {
    return { ok: false, reason: 'формат не поддержан: ' + (entry.playback.format || 'пусто') }
  }

  if (!isSafeUrl(entry.playback.url)) {
    return { ok: false, reason: 'URL не HTTPS или отсутствует' }
  }

  if (entry.rights.validUntil) {
    var until = Date.parse(entry.rights.validUntil)

    if (!isNaN(until) && until < (now || Date.now())) {
      return { ok: false, reason: 'срок прав истёк' }
    }
  }

  return { ok: true, reason: '' }
}

/**
 * Отфильтровать каталог. rejected — для диагностики, не для UI.
 */
function filter(list, now) {
  var accepted = []
  var rejected = []

  for (var i = 0; i < (list || []).length; i++) {
    var entry = normalize(list[i])

    if (!entry) {
      rejected.push({ id: list[i] && list[i].id, reason: 'некорректная запись' })
      continue
    }

    var decision = decide(entry, now)

    if (decision.ok) accepted.push(entry)
    else rejected.push({ id: entry.id, title: entry.title, reason: decision.reason })
  }

  return { items: accepted, rejected: rejected }
}

module.exports = {
  FORMATS: FORMATS,
  normalize: normalize,
  decide: decide,
  filter: filter,
  isSafeUrl: isSafeUrl
}

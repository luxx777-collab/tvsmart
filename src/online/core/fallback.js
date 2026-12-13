/**
 * TVSMART Online - error classification for fallback.
 *
 * A retry only helps for a temporary network problem. Repeating an auth error,
 * a blocked embed or an unsupported codec simply wastes the user's time and can
 * hammer a provider, so each failure is classified once and handled once.
 */
'use strict'

var TYPES = {
  auth: 'auth',
  notFound: 'not_found',
  rateLimit: 'rate_limit',
  server: 'server',
  cors: 'cors',
  timeout: 'timeout',
  region: 'region',
  embedBlocked: 'embed_blocked',
  codec: 'codec',
  expired: 'expired',
  empty: 'empty',
  unknown: 'unknown'
}

/**
 * Decide what a failure is and whether it may be retried.
 *
 * @param {*} error an Error, a result object, or a message string
 * @returns {{type:string, retry:boolean, resolveAgain:boolean, message:string}}
 */
function classify(error) {
  var message = ''
  var code = ''
  var status = 0

  if (error && typeof error === 'object') {
    message = String(error.message || error.reason || error.detail || '')
    code = String(error.code || '').toLowerCase()
    status = Number(error.status || error.statusCode || 0)
  }
  else {
    message = String(error || '')
  }

  var text = (code + ' ' + message).toLowerCase()

  function result(type, retry, resolveAgain) {
    return { type: type, retry: retry, resolveAgain: resolveAgain, message: message || reasonOf(type) }
  }

  if (/expired|истек|истёк|signed.*expire/.test(text)) return result(TYPES.expired, false, true)

  if (status === 401 || status === 403 || /unauthor|forbidden|auth|token|token/.test(text)) {
    // 403 from a media CDN is often an expired signature, not a login wall.
    if (status === 403) return result(TYPES.auth, false, true)

    return result(TYPES.auth, false, false)
  }

  if (status === 404 || /not.?found|не найден/.test(text)) return result(TYPES.notFound, false, false)
  if (status === 429 || /too many|rate.?limit|429/.test(text)) return result(TYPES.rateLimit, true, false)
  if (status >= 500 && status < 600) return result(TYPES.server, true, false)
  if (/cors|access-control|opaque/.test(text)) return result(TYPES.cors, false, false)
  if (/timeout|таймаут|timed out/.test(text)) return result(TYPES.timeout, true, false)
  if (/region|geo|страна|регион|not available in your/.test(text)) return result(TYPES.region, false, false)
  if (/embed|iframe|frame-ancestors|x-frame-options|встраиван/.test(text)) return result(TYPES.embedBlocked, false, false)
  if (/codec|decode|формат|unsupported.*type|hem|h265|hevc|ac-3/.test(text)) return result(TYPES.codec, false, false)
  if (/пуст|empty|no stream|нет поток|не вернул/.test(text)) return result(TYPES.empty, true, true)

  return result(TYPES.unknown, false, false)
}

function reasonOf(type) {
  var reasons = {
    auth: 'требуется авторизация или доступ запрещён',
    not_found: 'источник не найден',
    rate_limit: 'слишком много запросов',
    server: 'ошибка сервера источника',
    cors: 'CORS-политика браузера',
    timeout: 'таймаут запроса',
    region: 'недоступно в регионе',
    embed_blocked: 'встраивание запрещено',
    codec: 'неподдерживаемый кодек или формат',
    expired: 'ссылка устарела',
    empty: 'источник не вернул поток',
    unknown: 'неизвестная ошибка'
  }

  return reasons[type] || reasons.unknown
}

module.exports = {
  TYPES: TYPES,
  classify: classify,
  reasonOf: reasonOf
}

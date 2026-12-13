/**
 * TVSMART Online - HTTP layer.
 *
 * A small XMLHttpRequest wrapper instead of fetch():
 *  - works on old TV browsers that never got fetch();
 *  - supports hard timeouts, cancellation and Retry-After (HTTP 429);
 *  - returns honest error codes so diagnostics can tell CORS from offline.
 */
'use strict'

var util = require('./util')

var cache = {}

function nowMs() {
  return Date.now()
}

function createToken() {
  return {
    cancelled: false,
    xhrs: [],
    attach: function (xhr) {
      if (this.cancelled) {
        try { xhr.abort() } catch (e) { /* ignore */ }
        return
      }

      this.xhrs.push(xhr)
    },
    abort: function () {
      this.cancelled = true

      for (var i = 0; i < this.xhrs.length; i++) {
        try { this.xhrs[i].abort() } catch (e) { /* ignore */ }
      }

      this.xhrs = []
    }
  }
}

function cacheGet(key) {
  var entry = cache[key]

  if (!entry) return null
  if (entry.expires < nowMs()) {
    delete cache[key]
    return null
  }

  return entry
}

function cacheSet(key, ttl, data, meta) {
  if (!key || !ttl) return

  cache[key] = {
    at: nowMs(),
    expires: nowMs() + ttl,
    data: data,
    meta: meta
  }

  var keys = []

  for (var k in cache) {
    if (Object.prototype.hasOwnProperty.call(cache, k)) keys.push(k)
  }

  while (keys.length > 40) {
    delete cache[keys.shift()]
  }
}

function clearCache() {
  cache = {}
}

function cacheSize() {
  var count = 0

  for (var k in cache) {
    if (Object.prototype.hasOwnProperty.call(cache, k)) count++
  }

  return count
}

function parseRetryAfter(value) {
  if (!value) return 0

  var seconds = parseInt(value, 10)

  if (!isNaN(seconds)) return seconds * 1000

  var date = Date.parse(value)

  if (!isNaN(date)) return Math.max(0, date - nowMs())

  return 0
}

function fail(message, code, extra) {
  var error = new Error(message)

  error.code = code || 'error'

  if (extra) {
    for (var key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) error[key] = extra[key]
    }
  }

  return error
}

/**
 * Perform one XHR attempt.
 * @param {object} options
 * @param {number} attempt
 * @returns {Promise}
 */
function attempt(options, attempt) {
  attempt = attempt || 0

  return new Promise(function (resolve, reject) {
    var token = options.token
    var started = util.now()
    var settled = false
    var xhr = new XMLHttpRequest()

    function done(error, data, meta) {
      if (settled) return
      settled = true

      if (error) reject(error)
      else resolve({ data: data, meta: meta })
    }

    if (token && token.cancelled) {
      reject(fail('Запрос отменён', 'cancelled'))
      return
    }

    if (token) token.attach(xhr)

    try {
      xhr.open(options.method || 'GET', options.url, true)
    }
    catch (e) {
      reject(fail('Некорректный адрес: ' + options.url, 'url', { url: options.url }))
      return
    }

    xhr.timeout = options.timeout || 12000

    var headers = options.headers || {}

    for (var name in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, name)) {
        try { xhr.setRequestHeader(name, headers[name]) } catch (e) { /* ignore */ }
      }
    }

    if (options.range) {
      try { xhr.setRequestHeader('Range', options.range) } catch (e) { /* ignore */ }
    }

    var responseType = options.responseType || 'text'

    if (responseType !== 'text') {
      try { xhr.responseType = responseType } catch (e) { /* old browser: keep text */ }
    }

    function header(name) {
      try { return xhr.getResponseHeader(name) || '' } catch (e) { return '' }
    }

    function metaOf(status) {
      return {
        url: options.url,
        status: status,
        ms: Math.round(util.now() - started),
        attempt: attempt + 1,
        contentType: header('Content-Type'),
        contentLength: header('Content-Length')
      }
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4 || settled) return

      var status = xhr.status

      if (status >= 200 && status < 300) {
        var body = xhr.response

        if (responseType === 'json') {
          if (typeof body === 'string') {
            try { body = JSON.parse(body) }
            catch (e) { done(fail('Ответ не является JSON', 'json', metaOf(status))); return }
          }
        }
        else if (responseType !== 'text' && responseType !== 'arraybuffer' && typeof body === 'string') {
          body = xhr.responseText
        }

        done(null, body, metaOf(status))
        return
      }

      if (status === 0) {
        done(fail(
          navigator.onLine === false ? 'Нет подключения к сети' : 'Запрос заблокирован (CORS) или сеть недоступна',
          navigator.onLine === false ? 'offline' : 'cors',
          metaOf(0)
        ))
        return
      }

      var error = fail('HTTP ' + status, 'http', metaOf(status))

      error.status = status

      if (status === 429) {
        error.retryAfter = parseRetryAfter(xhr.getResponseHeader('Retry-After'))
      }

      done(error)
    }

    xhr.onerror = function () {
      done(fail(
        navigator.onLine === false ? 'Нет подключения к сети' : 'Сетевая ошибка или CORS',
        navigator.onLine === false ? 'offline' : 'network',
        metaOf(0)
      ))
    }

    xhr.ontimeout = function () {
      done(fail('Таймаут запроса (' + Math.round((options.timeout || 12000) / 1000) + ' с)', 'timeout', metaOf(0)))
    }

    xhr.onabort = function () {
      done(fail('Запрос отменён', 'cancelled', metaOf(0)))
    }

    try {
      xhr.send(options.body || null)
    }
    catch (e) {
      done(fail('Не удалось отправить запрос: ' + (e && e.message ? e.message : e), 'send', metaOf(0)))
    }
  })
}

/**
 * Request with timeout, retries and HTTP 429 handling.
 */
function request(options) {
  options = options || {}

  if (!options.url) return Promise.reject(fail('Пустой адрес запроса', 'url'))

  var cached = options.cache && options.cache.key ? cacheGet(options.cache.key) : null

  if (cached) {
    return Promise.resolve({
      data: cached.data,
      meta: util.assign({}, cached.meta, { cached: true, ms: 0 })
    })
  }

  var tries = typeof options.retries === 'number' ? options.retries : 1

  function run(attemptIndex) {
    return attempt(options, attemptIndex).catch(function (error) {
      if (error.code === 'cancelled') throw error

      var retryDelay = -1

      if (error.code === 'http' && error.status === 429 && attemptIndex < tries) {
        retryDelay = error.retryAfter > 0 && error.retryAfter <= 5000 ? error.retryAfter : 1200
      }
      else if ((error.code === 'network' || error.code === 'timeout') && attemptIndex < tries) {
        retryDelay = 500
      }

      if (retryDelay < 0) throw error

      return util.delay(retryDelay).then(function () {
        return run(attemptIndex + 1)
      })
    })
  }

  return run(0).then(function (result) {
    if (options.cache && options.cache.key) {
      cacheSet(options.cache.key, options.cache.ttl, result.data, result.meta)
    }

    return result
  })
}

function json(url, options) {
  return request(util.assign({ url: url, responseType: 'json' }, options || {})).then(function (result) {
    return result
  })
}

function text(url, options) {
  return request(util.assign({ url: url, responseType: 'text' }, options || {})).then(function (result) {
    return result
  })
}

/**
 * Request through Lampa's own network layer.
 *
 * `Lampa.Reguest.native()` uses Android.httpReq on Android, i.e. the native
 * HTTP client of the TV shell, which does not apply browser CORS. On other
 * platforms Lampa falls back to its normal ajax call; we report that honestly
 * instead of pretending CORS was bypassed.
 *
 * A new Reguest instance is created per call so nothing is left pending and
 * the caller can simply use the returned promise.
 *
 * @param {string} url
 * @param {object} options {timeout}
 * @returns {Promise<{data:*, meta:object}>}
 */
function nativeJson(url, options) {
  options = options || {}

  if (typeof window === 'undefined' || !window.Lampa || typeof window.Lampa.Reguest !== 'function') {
    return Promise.reject(fail('Lampa.Reguest недоступен', 'native'))
  }

  var Lampa = window.Lampa

  return new Promise(function (resolve, reject) {
    var network = null
    var settled = false
    var started = util.now()

    function done(error, data, meta) {
      if (settled) return
      settled = true

      if (error) reject(error)
      else resolve({ data: data, meta: meta })
    }

    try {
      network = new Lampa.Reguest()
      if (options.timeout) network.timeout(options.timeout)
    }
    catch (e) {
      done(fail('Не удалось создать Lampa.Reguest', 'native'))
      return
    }

    try {
      network.native(url, function (raw) {
        var data = raw

        if (typeof raw === 'string') {
          try { data = JSON.parse(raw) }
          catch (e) {
            done(fail('Ответ не является JSON', 'json', { url: url }))
            return
          }
        }

        done(null, data, {
          url: url,
          status: 200,
          ms: Math.round(util.now() - started),
          native: true
        })
      }, function (xhr, exception) {
        var status = xhr && xhr.status ? xhr.status : 0
        var code = status === 0 && exception !== 'timeout' ? 'cors' : (exception === 'timeout' ? 'timeout' : 'http')
        var message = 'Нативный запрос не выполнен (HTTP ' + status + ')'

        if (network && util.isFunction(network.errorDecode)) {
          try {
            var decoded = network.errorDecode(xhr, exception)
            if (decoded) message = decoded
          }
          catch (e) { /* keep the generic message */ }
        }

        var error = fail(message, code, { url: url, status: status })
        error.status = status
        done(error)
      }, null, { dataType: 'text', timeout: options.timeout || 12000 })
    }
    catch (e) {
      done(fail('Lampa.Reguest.native: ' + (e && e.message ? e.message : e), 'native'))
    }
  })
}

/**
 * Fetch the first bytes of a media file and describe what the server returned.
 */
function probe(url, token) {
  var isManifest = util.extensionOf(url) === 'm3u8'
  var started = util.now()

  return request({
    url: url,
    token: token,
    responseType: isManifest ? 'text' : 'arraybuffer',
    range: isManifest ? '' : 'bytes=0-2047',
    timeout: 10000,
    retries: 0,
    headers: isManifest ? { Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, */*' } : {}
  }).then(function (result) {
    var head = ''
    var ftyp = ''
    var manifest = false

    if (isManifest) {
      head = String(result.data || '').slice(0, 240)

      manifest = head.indexOf('#EXTM3U') === 0 || head.indexOf('\uFEFF#EXTM3U') === 0
    }
    else if (result.data && result.data.byteLength) {
      var bytes = new Uint8Array(result.data.slice(0, 16))

      ftyp = String.fromCharCode(bytes[4] || 0, bytes[5] || 0, bytes[6] || 0, bytes[7] || 0)

      head = ftyp
    }

    var meta = result.meta || {}

    return {
      ok: true,
      https: util.isHttps(url),
      status: meta.status || 0,
      ms: Math.round(util.now() - started),
      head: head,
      ftyp: ftyp,
      manifest: manifest,
      contentType: meta.contentType || '',
      contentLength: meta.contentLength || '',
      note: manifest ? 'Манифест HLS получен' : (ftyp ? 'Контейнер ' + ftyp : 'Ответ получен')
    }
  }).catch(function (error) {
    error.probe = true
    error.https = util.isHttps(url)
    error.ms = Math.round(util.now() - started)

    throw error
  })
}

module.exports = {
  createToken: createToken,
  request: request,
  json: json,
  text: text,
  nativeJson: nativeJson,
  probe: probe,
  clearCache: clearCache,
  cacheSize: cacheSize
}

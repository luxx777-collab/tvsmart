/**
 * TVSMART Clips - HTTP с отменой и таймаутом.
 *
 * Отдельная копия, чтобы clips.js был полностью самостоятельным и не зависел
 * от online.js. XHR выбран ради старых ТВ-браузеров.
 */
'use strict'

var util = require('./util')

function token() {
  return {
    cancelled: false,
    xhr: null,
    cancel: function () {
      this.cancelled = true

      if (this.xhr) {
        try { this.xhr.abort() } catch (e) { /* ignore */ }
      }
    }
  }
}

function error(message, code) {
  var e = new Error(message)

  e.code = code || 'error'

  return e
}

function get(url, options) {
  options = options || {}

  return new Promise(function (resolve, reject) {
    if (!url) {
      reject(error('Пустой адрес', 'url'))
      return
    }

    if (!util.isHttps(url)) {
      reject(error('Разрешены только HTTPS-адреса', 'url'))
      return
    }

    if (options.signal && options.signal.cancelled) {
      reject(error('Запрос отменён', 'cancelled'))
      return
    }

    var xhr = new XMLHttpRequest()
    var settled = false
    var started = util.now()

    if (options.signal) options.signal.xhr = xhr

    function done(fn, value) {
      if (settled) return
      settled = true
      fn(value)
    }

    try {
      xhr.open('GET', url, true)
    }
    catch (e) {
      reject(error('Некорректный адрес', 'url'))
      return
    }

    xhr.timeout = options.timeout || 10000

    try { xhr.responseType = options.responseType || 'text' } catch (e) { /* old browser */ }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return

      if (xhr.status >= 200 && xhr.status < 300) {
        done(resolve, {
          data: xhr.response,
          text: xhr.responseType === 'text' ? xhr.response : '',
          status: xhr.status,
          ms: Math.round(util.now() - started)
        })
        return
      }

      if (xhr.status === 0) {
        done(reject, error('Сеть или CORS недоступны', 'network'))
        return
      }

      done(reject, error('HTTP ' + xhr.status, 'http'))
    }

    xhr.onerror = function () { done(reject, error('Сетевая ошибка или CORS', 'network')) }
    xhr.ontimeout = function () { done(reject, error('Таймаут запроса', 'timeout')) }
    xhr.onabort = function () { done(reject, error('Запрос отменён', 'cancelled')) }

    try { xhr.send() }
    catch (e) { done(reject, error('Не удалось отправить запрос', 'send')) }
  })
}

module.exports = {
  token: token,
  get: get
}

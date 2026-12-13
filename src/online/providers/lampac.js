/**
 * LampacProvider - adapter for a user owned Lampac server.
 *
 * Status: DISABLED until a contract is confirmed (see docs/PROVIDERS.md).
 *
 * Why it is not active: a Lampac instance answers with different payloads
 * depending on its version, modules and provider set. Without access to a real
 * instance we cannot verify the response schema, so switching it on would mean
 * inventing data. The adapter therefore exposes the interface, can check that
 * a server is reachable, and refuses to return unverified search results.
 */
'use strict'

var http = require('../core/http')
var store = require('../core/store')
var common = require('./common')

var PROVIDER = {
  id: 'lampac',
  name: 'Lampac (свой сервер)',
  description: 'Личный сервер Lampac. Требует подключения и подтверждённого контракта API',
  kind: 'lampac',
  enabled: false,
  status: 'requires'
}

function baseUrl() {
  return store.lampacUrl()
}

function init() {
  return Promise.resolve(true)
}

function unverified(operation) {
  var error = new Error(
    'Lampac не подключён: операция «' + operation + '» недоступна до подтверждения контракта API. ' +
    'Укажите адрес сервера в настройках и сверьтесь с docs/PROVIDERS.md.'
  )

  error.code = 'unverified'

  return Promise.reject(error)
}

function search() {
  return unverified('поиск')
}

function getSeasons() {
  return unverified('сезоны')
}

function getEpisodes() {
  return unverified('серии')
}

function getVoices() {
  return unverified('озвучки')
}

function getStreams() {
  return unverified('источники')
}

function resolveStream() {
  return unverified('разрешение ссылки')
}

function healthCheck() {
  var url = baseUrl()

  if (!url) {
    return Promise.resolve({
      ok: false,
      status: 'disabled',
      detail: 'Сервер не указан: Настройки → TVSMART → Lampac',
      ms: 0
    })
  }

  return http.request({
    url: url,
    timeout: 5000,
    retries: 0,
    responseType: 'text'
  }).then(function (result) {
    return {
      ok: true,
      status: 'reachable',
      detail: 'Сервер отвечает (HTTP ' + (result.meta.status || 0) + ', ' + (result.meta.ms || 0) + ' мс), ' +
        'но контракт источников не подтверждён. Провайдер остаётся отключённым.',
      ms: result.meta.ms || 0
    }
  }).catch(function (error) {
    return {
      ok: false,
      status: error.code === 'cors' ? 'unknown' : 'error',
      detail: 'Сервер недоступен: ' + (error.message || error),
      ms: error.ms || 0
    }
  })
}

function destroy() {
  return Promise.resolve(true)
}

module.exports = {
  id: PROVIDER.id,
  name: PROVIDER.name,
  description: PROVIDER.description,
  kind: PROVIDER.kind,
  enabled: PROVIDER.enabled,
  status: PROVIDER.status,
  init: init,
  search: search,
  getSeasons: getSeasons,
  getEpisodes: getEpisodes,
  getVoices: getVoices,
  getStreams: getStreams,
  resolveStream: resolveStream,
  healthCheck: healthCheck,
  destroy: destroy,
  isConfigured: function () {
    return !!baseUrl()
  },
  failProvider: common.failProvider
}

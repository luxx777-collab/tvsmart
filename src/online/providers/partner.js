/**
 * PartnerProviderTemplate - skeleton for a future licensed partner balancer.
 *
 * DISABLED by default and not registered in the active provider list.
 *
 * A real partner integration requires:
 *   - a signed agreement and a test account;
 *   - a documented search endpoint (title/imdb_id/kinopoisk_id) and a
 *     documented stream endpoint with signed URLs;
 *   - written permission to display the partner's content in Lampa;
 *   - a rate limit policy and a support contact.
 *
 * Copy this file to create a partner adapter, fill the methods with real
 * requests and only then set enabled: true. Never hardcode tokens here: read
 * them from user settings or a server side proxy.
 */
'use strict'

var PROVIDER = {
  id: 'partner-template',
  name: 'Партнёр (шаблон)',
  description: 'Заготовка для лицензированного источника. Не подключена',
  kind: 'partner',
  enabled: false,
  status: 'unverified'
}

function reject(operation) {
  var error = new Error('Партнёрский провайдер не подключён: ' + operation)

  error.code = 'unverified'

  return Promise.reject(error)
}

function init() {
  return Promise.resolve(false)
}

function search() {
  return reject('поиск')
}

function getSeasons() {
  return reject('сезоны')
}

function getEpisodes() {
  return reject('серии')
}

function getVoices() {
  return reject('озвучки')
}

function getStreams() {
  return reject('источники')
}

function resolveStream() {
  return reject('разрешение ссылки')
}

function healthCheck() {
  return Promise.resolve({
    ok: false,
    status: 'disabled',
    detail: 'Партнёрский провайдер не подключён',
    ms: 0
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
  destroy: destroy
}

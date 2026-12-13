/**
 * TVSMART Online - external playback.
 *
 * When neither a native stream nor a trusted embed is available, the only
 * honest option is the official page. On TVs we hand the URL to the platform
 * (Lampa's own external player hook, then window.open) and tell the user what
 * will happen. We never silently pretend the film started.
 */
'use strict'

var util = require('../core/util')
var store = require('../core/store')
var router = require('./router')

function notify(text, style) {
  try {
    if (typeof window !== 'undefined' && window.Lampa && window.Lampa.Noty) {
      window.Lampa.Noty.show(util.esc(text), { style: style || 'info', time: 5000 })
    }
  }
  catch (e) { /* ignore */ }
}

function openExternalPlayer(url, item) {
  var data = {
    url: url,
    title: (item && item.title) || 'Видео',
    quality: {},
    timeline: {},
    external: true
  }

  try {
    if (window.Lampa && window.Lampa.Player && util.isFunction(window.Lampa.Player.play)) {
      window.Lampa.Player.play(data)

      return 'lampa-external'
    }
  }
  catch (e) { /* ignore */ }

  try {
    var opened = window.open(url, '_blank')

    if (opened) return 'window'

    return ''
  }
  catch (e) {
    return ''
  }
}

/**
 * Open the official page for a source that has no confirmed native/embed mode.
 *
 * @param {object} stream
 * @param {object} item
 * @returns {{ok:boolean, via:string, url:string, reason:string}}
 */
function play(stream, item) {
  var info = router.classify(stream)
  var url = info.pageUrl || (stream && stream.url) || ''

  if (!url) {
    store.diagPush('error', 'внешний просмотр: нет официальной страницы')

    return {
      ok: false,
      via: '',
      url: '',
      reason: 'У источника нет официальной страницы для внешнего просмотра'
    }
  }

  if (!util.isHttps(url)) {
    return {
      ok: false,
      via: '',
      url: url,
      reason: 'Ссылка не HTTPS: внешний просмотр заблокирован'
    }
  }

  var via = openExternalPlayer(url, item)

  if (!via) {
    notify('Не удалось открыть внешний плеер. Адрес: ' + util.hostOf(url), 'error')
    store.diagPush('error', 'внешний просмотр не открылся: ' + util.hostOf(url))

    return {
      ok: false,
      via: '',
      url: url,
      reason: 'Платформа не дала открыть внешнюю ссылку'
    }
  }

  notify('Открываю официальную страницу: ' + util.hostOf(url))
  store.diagPush('playback', 'внешний просмотр через ' + via + ': ' + util.hostOf(url))

  return {
    ok: true,
    via: via,
    url: url,
    reason: info.reasons.join('; ')
  }
}

module.exports = {
  play: play
}

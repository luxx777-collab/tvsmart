/**
 * TVSMART Clips - точка входа плагина.
 *
 * Отдельный самостоятельный бандл clips.js. Не зависит от test.js и online.js.
 * Глобальный флаг: window.tvsmart_clips_ready (v2 документ использует
 * tvsmartClipsBoot для демо, но по ТЗ проекта нужен префикс tvsmart_).
 */
'use strict'

var VERSION = '1.0.0'
var LOG = '[TVSMART Clips]'

var ui = require('./ui')
var store = require('./core/store')
var providers = require('./core/providers')
var player = require('./player')

var ALREADY = !!(typeof window !== 'undefined' && window.tvsmart_clips_ready)

function log() {
  try {
    var args = Array.prototype.slice.call(arguments)

    args.unshift(LOG)
    console.log.apply(console, args)
  }
  catch (e) { /* ignore */ }
}

function injectCss() {
  try {
    if (document.getElementById('tvsmart-clips-css')) return

    var style = document.createElement('style')

    style.id = 'tvsmart-clips-css'
    style.type = 'text/css'
    style.appendChild(document.createTextNode(
      '.tvsmart-clips{--c-bg:#101114;--c-card:#23262D;--c-text:#FFFFFF;--c-muted:#A7ABB4;--c-accent:#7C5CFC;--c-accent2:#37D6C0;color:var(--c-text)}' +
      '.tvsmart-clips__row{display:flex;padding:.5em 0;border-bottom:1px solid rgba(255,255,255,.07)}' +
      '.tvsmart-clips__key{flex:0 0 44%;padding-right:1em;color:var(--c-muted)}' +
      '.tvsmart-clips__value{flex:1 1 auto;word-break:break-word}' +
      '.tvsmart-clips-menu .menu__ico svg{color:#37D6C0}'
    ))

    document.head.appendChild(style)
  }
  catch (e) { /* ignore */ }
}

function icon() {
  return '<svg viewBox="0 0 24 24" width="24" height="24">' +
    '<path fill="currentColor" d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm1 3v8h14V8H5zm5 1.2l4.2 2.8L10 14.8V9.2z"/>' +
    '</svg>'
}

function addMenuItem() {
  try {
    if (!store.isEnabled()) return

    var list = $('.menu .menu__list').eq(0)

    if (!list.length) return
    if (list.find('[data-tvsmart-clips]').length) return

    var item = $('<li class="menu__item selector tvsmart-clips-menu" data-tvsmart-clips="1">' +
      '<div class="menu__ico">' + icon() + '</div>' +
      '<div class="menu__text">TVSMART Clips</div>' +
      '</li>')

    item.on('hover:enter', function () { ui.openMenu() })

    list.append(item)
  }
  catch (e) {
    store.diagPush('error', 'пункт меню: ' + (e && e.message ? e.message : e))
  }
}

function addSettings() {
  try {
    if (!window.Lampa.SettingsApi) return

    window.Lampa.SettingsApi.addComponent({
      component: 'tvsmart_clips',
      name: 'TVSMART Clips',
      icon: icon()
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: store.SETTINGS.enabled, type: 'trigger', default: true },
      field: { name: 'Включить TVSMART Clips', description: 'Пункт меню и каталог нейтральных роликов' },
      onChange: function () {
        $('[data-tvsmart-clips]').remove()

        if (store.isEnabled()) setTimeout(addMenuItem, 200)
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: store.SETTINGS.pageSize, type: 'select', values: { 6: '6', 12: '12', 18: '18', 24: '24' }, default: 12 },
      field: { name: 'Записей на странице', description: 'Для слабых телевизоров лучше 6–12' },
      onChange: function () {
        ui.openCatalog({ page: 0 })
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: store.SETTINGS.diagnostics, type: 'trigger', default: true },
      field: { name: 'Вести диагностику', description: 'Локальный журнал без ссылок с токенами' }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: 'tvsmart_clips_open', type: 'button', default: '' },
      field: { name: 'Открыть каталог TVSMART Clips' },
      onChange: function () { ui.openMenu() }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: 'tvsmart_clips_clear', type: 'button', default: '' },
      field: { name: 'Очистить диагностику Clips' },
      onChange: function () {
        store.clearDiagnostics()
        if (window.Lampa.Noty) window.Lampa.Noty.show('Диагностика TVSMART Clips очищена')
      }
    })

    window.Lampa.SettingsApi.addParam({
      component: 'tvsmart_clips',
      param: { name: 'tvsmart_clips_version', type: 'static', default: '' },
      field: { name: 'Версия TVSMART Clips: ' + VERSION }
    })
  }
  catch (e) {
    store.diagPush('error', 'настройки: ' + (e && e.message ? e.message : e))
  }
}

function registerManifest() {
  try {
    window.Lampa.Manifest.plugins = {
      type: 'video',
      name: 'TVSMART Clips',
      version: VERSION,
      description: 'Нейтральные открытые ролики: MP4 и HLS',
      component: 'tvsmart_clips',
      onContextMenu: function () {
        return {
          title: 'TVSMART Clips',
          name: 'TVSMART Clips',
          description: 'Нейтральные открытые ролики'
        }
      },
      onContextLauch: function () {
        ui.openMenu()
      },
      onContextLaunch: function () {
        ui.openMenu()
      }
    }
  }
  catch (e) {
    store.diagPush('error', 'манифест: ' + (e && e.message ? e.message : e))
  }
}

function init() {
  if (window.tvsmart_clips_ready) return

  try {
    injectCss()
    addSettings()
    registerManifest()

    player.hook()

    setTimeout(addMenuItem, 1200)
    setTimeout(addMenuItem, 3000)

    providers.refresh(6000).then(function (items) {
      store.diagPush('catalog', 'каталог: ' + items.length + ' записей (' + providers.catalog.origin + ')')
    })

    window.tvsmart_clips_ready = true

    log('v' + VERSION + ' ready')
  }
  catch (e) {
    window.tvsmart_clips_ready = true

    store.setLastError(e && e.message ? e.message : String(e))
    store.diagPush('error', 'инициализация: ' + (e && e.message ? e.message : e))

    log('init failed', e && e.message ? e.message : e)
  }
}

function boot() {
  if (ALREADY) return

  if (!window.Lampa) {
    log('Lampa недоступна')
    return
  }

  if (!window.Lampa.Listener) {
    log('Lampa.Listener недоступен')
    return
  }

  if (window.appready) init()
  else {
    window.Lampa.Listener.follow('app', function (event) {
      if (event && event.type === 'ready') init()
    })
  }
}

boot()

module.exports = {
  version: VERSION,
  init: init,
  ui: ui,
  store: store,
  providers: providers,
  player: player
}

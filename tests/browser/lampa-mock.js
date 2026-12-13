/**
 * Minimal Lampa API mock for browser integration tests.
 *
 * It implements only the methods TVSMART uses, with the same semantics:
 *  - Manifest.plugins is an array with a push-setter;
 *  - Storage stores JSON and field() returns a string default;
 *  - Listener/Player/PlayerVideo are simple event buses;
 *  - Select/Modal capture their options for the test to click through.
 *
 * This is a test double, not a replacement for Lampa.
 */
(function () {
  'use strict'

  function bus() {
    var listeners = {}

    return {
      _listeners: listeners,
      add: function (name, fn) {
        if (!listeners[name]) listeners[name] = []
        if (listeners[name].indexOf(fn) === -1) listeners[name].push(fn)
        return this
      },
      follow: function (name, fn) {
        var self = this

        String(name).split(',').forEach(function (part) {
          self.add(part, fn)
        })

        return this
      },
      remove: function (name, fn) {
        if (!listeners[name]) return this

        var index = listeners[name].indexOf(fn)

        if (index > -1) listeners[name].splice(index, 1)

        return this
      },
      has: function (name, fn) {
        return !!listeners[name] && listeners[name].indexOf(fn) > -1
      },
      send: function (name, event) {
        var list = (listeners[name] || []).slice()

        for (var i = 0; i < list.length; i++) list[i](event || {})

        return this
      },
      destroy: function () {
        listeners = {}
      }
    }
  }

  var plugins = []

  // Read the requested keyboard API from the fixture URL before Lampa exists.
  // Default is the verified current API (Lampa.Input.edit).
  window.__inputMode = (function () {
    try {
      var params = new URLSearchParams(window.location.search)

      return params.get('input') || 'edit'
    }
    catch (e) {
      return 'edit'
    }
  })()

  var manifest = {
    app_version: '3.5.3-test',
    app_digital: 1,
    cub_domain: 'cub.example',
    plugins: null
  }

  Object.defineProperty(manifest, 'plugins', {
    get: function () {
      return plugins
    },
    set: function (value) {
      plugins.push(value)
    }
  })

  var Storage = {
    get: function (name, fallback) {
      var raw = window.localStorage.getItem('lampa_' + name)

      if (raw === null) return fallback

      try {
        return JSON.parse(raw)
      }
      catch (e) {
        return raw
      }
    },
    set: function (name, value) {
      window.localStorage.setItem('lampa_' + name, JSON.stringify(value))
    },
    field: function (name) {
      return Storage.get(name, '')
    }
  }

  window.__noty = []
  window.__selects = []
  window.__modals = []
  window.__plays = []
  window.__activity = []
  window.__searchSources = []
  window.__components_get = {}
  window.__components = {}
  window.__params = {}
  window.__nativeRequests = []
  window.__video = { currentTime: 0, duration: 0, videoWidth: 1920, videoHeight: 1080 }

  var Noty = {
    show: function (text, options) {
      window.__noty.push({ text: String(text), options: options || {} })
    }
  }

  var Select = {
    show: function (options) {
      window.__select = options
      window.__selects.push(options)
    }
  }

  var Modal = {
    open: function (options) {
      window.__modal = options
      window.__modals.push(options)
    },
    close: function () {
      window.__modal = null
    }
  }

  var Controller = {
    toggle: function () {},
    enabled: function () {
      return { name: 'content' }
    }
  }

  var Player = {
    listener: bus(),
    play: function (data) {
      window.__plays.push(data)
    }
  }

  var PlayerVideo = {
    listener: bus(),
    video: function () {
      return window.__video
    }
  }

  // Lampa.Reguest.native: on Android Lampa uses its native HTTP client, here
  // fetch() stands in for it so the plugin's transport code is really executed.
  var Reguest = function () {
    this.timeout = function () {}
    this.clear = function () {}
    this.errorDecode = function (xhr) {
      return xhr && xhr.message ? xhr.message : 'сетевая ошибка'
    }
    this.native = function (url, complete, error) {
      window.__nativeRequests.push(url)

      fetch(url).then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.text()
      }).then(function (text) {
        complete(text)
      }).catch(function (e) {
        error({ status: 0, message: String(e && e.message ? e.message : e) }, 'network')
      })
    }
  }

  var SettingsApi = {
    addComponent: function (data) {
      window.__components[data.component] = data
    },
    addParam: function (data) {
      if (!window.__params[data.component]) window.__params[data.component] = []
      window.__params[data.component].push(data)
    }
  }

  window.Lampa = {
    Manifest: manifest,
    Storage: Storage,
    Listener: bus(),
    Noty: Noty,
    Select: Select,
    Modal: Modal,
    Controller: Controller,
    Player: Player,
    PlayerVideo: PlayerVideo,
    SettingsApi: SettingsApi,
    Reguest: Reguest,
    Platform: {
      get: function () { return 'browser' },
      version: function () { return 'test' },
      screen: function () { return true }
    },
    Activity: {
      active: function () { return null },
      push: function (data) { window.__activity.push(data) }
    },
    Component: {
      get: function (name) { return window.__components_get ? window.__components_get[name] : null }
    },
    Search: {
      listener: bus(),
      addSource: function (source) { window.__searchSources.push(source) },
      removeSource: function (source) {
        var i = window.__searchSources.indexOf(source)
        if (i > -1) window.__searchSources.splice(i, 1)
      },
      open: function () {},
      close: function () {}
    },
    Timeline: {
      link: function () { return {} },
      view: function () { return {} }
    },
    // Two keyboard APIs coexist in the wild. The default mock exposes BOTH
    // shapes only when a test asks for it, so each variant is exercised
    // separately instead of hiding a missing adapter behind a forgiving mock.
    //
    //   inputMode=callable  Lampa.Input(options)
    //   inputMode=edit      Lampa.Input.edit(params, cb)   (verified Lampa)
    //   inputMode=none      neither - the plugin must report it clearly
    Input: makeInput(window.__inputMode),
    Utils: {
      hash: function (value) { return String(value).length }
    }
  }

  function makeInput(mode) {
    if (mode === 'callable') {
      return function (options) {
        window.__input = options
      }
    }

    if (mode === 'edit') {
      return {
        edit: function (params, callback) {
          window.__inputParams = params
          window.__inputCallback = callback
          window.__input = {
            params: params,
            input: params && params.value,
            onSearch: function (value) { callback(value) }
          }
        }
      }
    }

    // 'none': Lampa.Input exists but is neither callable nor has edit().
    return {}
  }

  window.__choose = function (title) {
    var options = window.__select

    if (!options) throw new Error('Select is not open')

    var found = null

    for (var i = 0; i < options.items.length; i++) {
      if (options.items[i].title === title) found = options.items[i]
    }

    if (!found) {
      throw new Error('No item "' + title + '". Available: ' + options.items.map(function (item) {
        return item.title
      }).join(' | '))
    }

    if (options.onSelect) return options.onSelect(found, {})

    return null
  }

  window.__enterInput = function (value) {
    if (window.__inputMode === 'edit') {
      if (!window.__inputCallback) throw new Error('Input.edit was not opened')
      return window.__inputCallback(value)
    }

    if (!window.__input || !window.__input.onSearch) throw new Error('Lampa.Input was not opened')

    return window.__input.onSearch(value)
  }

  window.__titles = function () {
    if (!window.__select) return []

    return window.__select.items.map(function (item) {
      return item.title
    })
  }

  window.__modalText = function () {
    if (!window.__modal) return ''

    var html = window.__modal.html

    return html && html.text ? html.text() : String(html || '')
  }

  window.appready = true
})()

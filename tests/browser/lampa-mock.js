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
  window.__components = {}
  window.__params = {}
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
    Platform: {
      get: function () { return 'browser' },
      version: function () { return 'test' },
      screen: function () { return true }
    },
    Activity: {
      active: function () { return null }
    },
    Timeline: {
      link: function () { return {} },
      view: function () { return {} }
    },
    Input: function (options) {
      window.__input = options
    },
    Utils: {
      hash: function (value) { return String(value).length }
    }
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

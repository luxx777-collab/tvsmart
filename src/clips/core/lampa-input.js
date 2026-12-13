/**
 * TVSMART - Lampa input adapter (shared by Clips and Online).
 *
 * Lampa changed its keyboard API between versions:
 *
 *   old / some builds:  Lampa.Input({onSearch: fn})
 *   verified current:   Lampa.Input.edit({value: '...'}, function (value) {})
 *
 * The verified commit a252b3c384ecd33c8bd8424e4cc79e84bff3fb7c exports
 * `Lampa.Input.edit` (src/interaction/settings/input.js, `export default
 * { edit }`) - `Lampa.Input` itself is not callable there.
 *
 * This module is intentionally duplicated as
 * src/online/core/lampa-input.js and src/clips/core/lampa-input.js because the
 * three bundles are built independently and must not depend on each other.
 */
'use strict'

function isFunction(value) {
  return typeof value === 'function'
}

function inputObject() {
  try {
    if (typeof window !== 'undefined' && window.Lampa) return window.Lampa.Input || null
  }
  catch (e) { /* ignore */ }

  return null
}

/**
 * @returns {string} 'callable' | 'edit' | 'none'
 */
function variant() {
  var input = inputObject()

  if (isFunction(input)) return 'callable'
  if (input && isFunction(input.edit)) return 'edit'

  return 'none'
}

function supported() {
  return variant() !== 'none'
}

/**
 * Open Lampa's keyboard and route the confirmed value to the callback.
 *
 * @param {object} options {value, title, onSearch, onBack, onCancel}
 * @returns {boolean} true when the keyboard was opened
 */
function open(options) {
  options = options || {}

  var value = options.value === null || typeof options.value === 'undefined' ? '' : String(options.value)
  var kind = variant()
  var finished = false

  function done(text) {
    if (finished) return

    finished = true

    if (options.onSearch) options.onSearch(String(text === null || typeof text === 'undefined' ? '' : text))
  }

  if (kind === 'none') return false

  try {
    if (kind === 'callable') {
      window.Lampa.Input({
        input: value,
        value: value,
        title: options.title || '',
        onSearch: done,
        onBack: function () {
          if (options.onBack) options.onBack()
        },
        onCancel: function () {
          if (options.onCancel) options.onCancel()
          else if (options.onBack) options.onBack()
        }
      })

      return true
    }

    var result = window.Lampa.Input.edit({
      title: options.title || '',
      value: value,
      keyboard: options.keyboard
    }, function (text) {
      done(text)
    })

    if (result && isFunction(result.catch)) {
      result.catch(function () {
        if (options.onBack) options.onBack()
      })
    }

    return true
  }
  catch (e) {
    return false
  }
}

module.exports = {
  variant: variant,
  supported: supported,
  open: open
}

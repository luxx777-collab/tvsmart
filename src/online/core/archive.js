/**
 * TVSMART Online - archive.org helpers.
 *
 * Only the documented public endpoints are used:
 *   https://archive.org/metadata/<identifier>
 *   https://archive.org/advancedsearch.php
 *   https://archive.org/download/<identifier>/<file>
 *
 * Nothing is invented: a stream exists only if a real MP4 file with a verified
 * height exists in the item's metadata.
 */
'use strict'

var util = require('./util')

var METADATA_URL = 'https://archive.org/metadata/'
var DOWNLOAD_BASE = 'https://archive.org/download/'
var DETAILS_BASE = 'https://archive.org/details/'

function metadataUrl(identifier) {
  return METADATA_URL + encodeURIComponent(identifier)
}

function detailsUrl(identifier) {
  return DETAILS_BASE + encodeURIComponent(identifier)
}

function downloadUrl(identifier, name) {
  return DOWNLOAD_BASE + encodeURIComponent(identifier) + '/' + String(name || '').split('/').map(encodeURIComponent).join('/')
}

function posterUrl(identifier) {
  return 'https://archive.org/services/img/' + encodeURIComponent(identifier)
}

function lengthOf(file) {
  var length = parseFloat(file && (file.length || file.duration))

  if (isNaN(length)) {
    // Some items report "HH:MM:SS" in the length field.
    var match = String(file && file.length || '').match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/)

    if (match) length = parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseFloat(match[3])
  }

  return isFinite(length) ? Math.round(length) : 0
}

function heightOf(file) {
  var height = parseInt(file && file.height, 10)

  if (height) return height

  var name = String(file && file.name || '')
  var match = name.match(/(\d{3,4})p/i)

  return match ? parseInt(match[1], 10) : 0
}

function widthOf(file) {
  return parseInt(file && file.width, 10) || 0
}

function isMp4(file) {
  return /\.mp4$/i.test(String(file && file.name || ''))
}

/**
 * Pick the best MP4 rendition per height. The same film often has several
 * files that report the same resolution; only the largest is kept.
 */
function renditions(files) {
  var byHeight = {}
  var list = []

  for (var i = 0; i < (files || []).length; i++) {
    var file = files[i]

    if (!isMp4(file)) continue

    var height = heightOf(file)

    if (!height) continue

    var length = lengthOf(file)

    if (!length) continue

    var candidate = {
      file: file.name,
      height: height,
      width: widthOf(file),
      duration: length,
      size: Number(file.size) || 0,
      source: String(file.source || 'original')
    }

    var key = String(height)

    if (!byHeight[key] || candidate.size > byHeight[key].size) byHeight[key] = candidate
  }

  for (var k in byHeight) {
    if (Object.prototype.hasOwnProperty.call(byHeight, k)) list.push(byHeight[k])
  }

  list.sort(function (a, b) {
    return b.height - a.height
  })

  return list
}

function licenseOf(metadata) {
  var meta = metadata || {}
  var url = String(meta.licenseurl || '').replace(/^http:/, 'https:')

  return {
    url: url,
    name: licenseName(url)
  }
}

function licenseName(url) {
  var text = String(url || '').toLowerCase()

  if (!text) return ''
  if (text.indexOf('publicdomain/zero') > -1) return 'CC0 1.0'
  if (text.indexOf('publicdomain/mark') > -1) return 'Public Domain Mark 1.0'
  if (text.indexOf('/publicdomain/') > -1) return 'Public Domain'
  if (text.indexOf('by-sa') > -1) return 'CC BY-SA'
  if (text.indexOf('by-sa') > -1) return 'CC BY-SA'
  if (text.indexOf('by-nc-nd') > -1) return 'CC BY-NC-ND'
  if (text.indexOf('by-nc-sa') > -1) return 'CC BY-NC-SA'
  if (text.indexOf('by-nc') > -1) return 'CC BY-NC'
  if (text.indexOf('by-nd') > -1) return 'CC BY-ND'
  if (text.indexOf('/by/') > -1) return 'CC BY'

  return ''
}

function creatorOf(metadata) {
  var creator = metadata && metadata.creator

  if (util.isArray(creator)) return creator.join(', ')
  if (typeof creator === 'string') return creator

  return ''
}

function yearOf(metadata) {
  var meta = metadata || {}
  var source = String(meta.date || meta.year || meta.publicdate || '')
  var match = source.match(/(1[89][0-9]{2}|20[0-9]{2}|21[0-9]{2})/)

  return match ? parseInt(match[1], 10) : 0
}

function languageOf(metadata) {
  var language = metadata && metadata.language

  if (util.isArray(language)) language = language[0]

  return String(language || '').toLowerCase()
}

/**
 * Turn metadata into a neutral film candidate (no provider fields yet).
 */
function toFilm(identifier, data) {
  var meta = (data && data.metadata) || {}
  var files = (data && data.files) || []
  var versions = renditions(files)

  return {
    identifier: identifier,
    title: String(meta.title || identifier).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, ''),
    year: yearOf(meta),
    duration: versions.length ? versions[0].duration : 0,
    creator: creatorOf(meta),
    license: licenseOf(meta),
    rights: String(meta.rights || ''),
    language: languageOf(meta),
    description: String(meta.description || '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').slice(0, 1200),
    subject: util.isArray(meta.subject) ? meta.subject.join(', ') : String(meta.subject || ''),
    pageUrl: detailsUrl(identifier),
    poster: posterUrl(identifier),
    versions: versions
  }
}

/**
 * Stable stream rows for a film candidate. One row per real rendition.
 * HLS renditions of the same item keep the master URL as their parent.
 */
function streamsOf(film) {
  var list = []
  var versions = (film && film.versions) || []

  for (var i = 0; i < versions.length; i++) {
    var version = versions[i]

    list.push({
      url: downloadUrl(film.identifier, version.file),
      type: 'mp4',
      quality: util.qualityLabel(version.height),
      height: version.height,
      width: version.width,
      duration: version.duration,
      size: version.size,
      voice: 'Оригинал',
      voiceLang: film.language === 'russian' || film.language === 'rus' ? 'ru' : (film.language || 'en').slice(0, 2),
      original: true,
      ads: false,
      source: 'archive.org',
      file: version.file
    })
  }

  return list
}

module.exports = {
  metadataUrl: metadataUrl,
  detailsUrl: detailsUrl,
  downloadUrl: downloadUrl,
  posterUrl: posterUrl,
  renditions: renditions,
  licenseOf: licenseOf,
  licenseName: licenseName,
  creatorOf: creatorOf,
  yearOf: yearOf,
  languageOf: languageOf,
  toFilm: toFilm,
  streamsOf: streamsOf,
  lengthOf: lengthOf,
  heightOf: heightOf,
  isMp4: isMp4
}

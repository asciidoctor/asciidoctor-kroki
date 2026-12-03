const { version } = require('../package.json')
const pako = require('pako')

const MAX_URI_DEFAULT_VALUE = 4000
const REFERER = `asciidoctor/kroki.js/${version}`

/**
 * Builds the query string that carries the diagram options.
 * The options are only sent as query parameters, with GET and with POST. A custom request header,
 * such as Kroki-Diagram-Options-*, would make a browser send a CORS preflight request that the
 * Kroki server has to allow.
 *
 * @param {Object<string, string|number>} opts - diagram options
 * @returns {string} the query string, including the leading "?", or an empty string without options
 */
const optionsQueryString = (opts) => {
  const queryParams = Object.entries(opts).map(([key, value]) => `${key}=${encodeURIComponent(value.toString())}`).join('&')
  return queryParams ? `?${queryParams}` : ''
}

module.exports.KrokiDiagram = class KrokiDiagram {
  constructor (type, format, text, opts) {
    this.text = text
    this.type = type
    this.format = format
    this.opts = opts
  }

  getDiagramUri (serverUrl) {
    return `${serverUrl}/${this.type}/${this.format}/${this.encode()}${optionsQueryString(this.opts)}`
  }

  encode () {
    const data = Buffer.from(this.text, 'utf8')
    const compressed = pako.deflate(data, { level: 9 })
    return Buffer.from(compressed)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  }
}

module.exports.KrokiClient = class KrokiClient {
  constructor (doc, httpClient) {
    const maxUriLengthValue = parseInt(doc.getAttribute('kroki-max-uri-length', MAX_URI_DEFAULT_VALUE.toString()))
    this.maxUriLength = isNaN(maxUriLengthValue) ? MAX_URI_DEFAULT_VALUE : maxUriLengthValue
    this.httpClient = httpClient
    const method = doc.getAttribute('kroki-http-method', 'adaptive').toLowerCase()
    if (method === 'get' || method === 'post' || method === 'adaptive') {
      this.method = method
    } else {
      console.warn(`Invalid value '${method}' for kroki-http-method attribute. The value must be either: 'get', 'post' or 'adaptive'. Proceeding using: 'adaptive'.`)
      this.method = 'adaptive'
    }
    this.doc = doc
  }

  getTextContent (krokiDiagram) {
    return this.getImage(krokiDiagram, 'utf8')
  }

  getImage (krokiDiagram, encoding) {
    const serverUrl = this.getServerUrl()
    const type = krokiDiagram.type
    const format = krokiDiagram.format
    const text = krokiDiagram.text
    const opts = krokiDiagram.opts
    const headers = {
      Referer: REFERER
    }
    // the diagram source is sent as the body, and the diagram options as query parameters
    const postUri = `${serverUrl}/${type}/${format}${optionsQueryString(opts)}`
    if (this.method === 'adaptive' || this.method === 'get') {
      const uri = krokiDiagram.getDiagramUri(serverUrl)
      if (uri.length > this.maxUriLength) {
        // The request URI is longer than the max URI length.
        if (this.method === 'get') {
          // The request might be rejected by the server with a 414 Request-URI Too Large.
          // Consider using the attribute kroki-http-method with the value 'adaptive'.
          return this.httpClient.get(uri, headers, encoding)
        }
        return this.httpClient.post(postUri, text, headers, encoding)
      }
      return this.httpClient.get(uri, headers, encoding)
    }
    return this.httpClient.post(postUri, text, headers, encoding)
  }

  getServerUrl () {
    return this.doc.getAttribute('kroki-server-url') || 'https://kroki.io'
  }
}

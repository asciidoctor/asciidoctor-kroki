import pako from 'pako'
import packageJson from '../package.json' with { type: 'json' }
import { attrValue } from './attributes.js'
import { toBase64 } from './base64.js'
import { HttpError } from './http-error.js'

/** @type {number} Default maximum URI length before switching to POST. */
const MAX_URI_DEFAULT_VALUE = 4000

/** @type {Object<string, string>} Maps diagram output format to its expected MIME type. */
const MIME_TYPES = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  pdf: 'application/pdf',
  txt: 'text/plain',
  atxt: 'text/plain',
  utxt: 'text/plain',
  base64: 'text/plain',
}

/** @type {string} Referer header value sent with every request. */
const REFERER = `asciidoctor/kroki.js/${packageJson.version}`

/**
 * Builds the query string that carries the diagram options.
 * The options are only sent as query parameters, with GET and with POST. A custom request header,
 * such as `Kroki-Diagram-Options-*`, would make a browser send a CORS preflight request that the
 * Kroki server has to allow.
 *
 * @param {Object<string, string|number>} opts - Diagram options.
 * @returns {string} The query string, including the leading `?`, or an empty string without options.
 */
const optionsQueryString = (opts) => {
  const queryParams = Object.entries(opts)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value.toString())}`,
    )
    .join('&')
  return queryParams ? `?${queryParams}` : ''
}

/**
 * Represents a Kroki diagram, holding its type, output format, source text, and rendering options.
 */
export class KrokiDiagram {
  /**
   * @param {string} type - Diagram type (e.g. `plantuml`, `mermaid`).
   * @param {string} format - Output format (e.g. `svg`, `png`).
   * @param {string} text - Diagram source text.
   * @param {Object<string, string|number>} opts - Diagram-specific rendering options forwarded as query parameters.
   */
  constructor(type, format, text, opts) {
    this.text = text
    this.type = type
    this.format = format
    this.opts = opts
  }

  /**
   * Builds the GET URI for this diagram against the given Kroki server URL.
   * Options are appended as URL-encoded query parameters.
   *
   * @param {string} serverUrl - Base URL of the Kroki server (e.g. `https://kroki.io`), with or
   *   without trailing slashes.
   * @returns {string} Fully-qualified diagram URI.
   */
  getDiagramUri(serverUrl) {
    return `${serverUrl.replace(/\/+$/, '')}/${this.type}/${this.format}/${this.encode()}${optionsQueryString(this.opts)}`
  }

  /**
   * Encodes the diagram source text using zlib deflate (level 9) and base64url encoding,
   * as required by the Kroki GET endpoint.
   *
   * @returns {string} Base64url-encoded deflated representation of the diagram text.
   */
  encode() {
    const bytes = new TextEncoder().encode(this.text)
    const compressed = pako.deflate(bytes, { level: 9 })
    return toBase64(compressed).replace(/\+/g, '-').replace(/\//g, '_')
  }
}

/**
 * HTTP client that communicates with a Kroki server to fetch rendered diagrams.
 * Supports GET, POST, and adaptive (GET with POST fallback when the URI is too long) strategies.
 */
export class KrokiClient {
  /**
   * @param {Object} doc - Asciidoctor document whose attributes configure the client
   *   (`kroki-server-url`, `kroki-http-method`, `kroki-max-uri-length`).
   * @param {Object} httpClient - HTTP adapter exposing `get(uri, headers, encoding)` and
   *   `post(uri, body, headers, encoding)` methods.
   */
  constructor(doc, httpClient) {
    const maxUriLengthValue = parseInt(
      doc.getAttribute(
        'kroki-max-uri-length',
        MAX_URI_DEFAULT_VALUE.toString(),
      ),
      10,
    )
    this.maxUriLength = Number.isNaN(maxUriLengthValue)
      ? MAX_URI_DEFAULT_VALUE
      : maxUriLengthValue
    this.httpClient = httpClient
    const method = doc
      .getAttribute('kroki-http-method', 'adaptive')
      .toLowerCase()
    if (method === 'get' || method === 'post' || method === 'adaptive') {
      this.method = method
    } else {
      doc
        .getLogger()
        .warn(
          `Invalid value '${method}' for kroki-http-method attribute. The value must be either: 'get', 'post' or 'adaptive'. Proceeding using: 'adaptive'.`,
        )
      this.method = 'adaptive'
    }
    this.doc = doc
  }

  /**
   * Fetches the diagram from Kroki and returns its content as a UTF-8 string.
   * Typically used for text-based formats such as SVG.
   *
   * @param {KrokiDiagram} krokiDiagram - Diagram to render.
   * @returns {Promise<string>} Rendered diagram content.
   */
  async getTextContent(krokiDiagram) {
    return this.getImage(krokiDiagram, 'utf8')
  }

  /**
   * Fetches the rendered diagram from Kroki using the configured HTTP method strategy.
   *
   * In `adaptive` mode the request is sent as GET; if the resulting URI exceeds
   * {@link KrokiClient#maxUriLength} the diagram source is sent via POST instead.
   * In `get` mode GET is always used (the server may respond with 414 for very long URIs).
   * In `post` mode POST is always used.
   *
   * @param {KrokiDiagram} krokiDiagram - Diagram to render.
   * @param {BufferEncoding|null} encoding - Encoding for the response body, or `null` for binary.
   * @returns {Promise<string>} Rendered diagram content.
   */
  async getImage(krokiDiagram, encoding) {
    const serverUrl = this.getServerUrl()
    const type = krokiDiagram.type
    const format = krokiDiagram.format
    const headers = {
      Referer: REFERER,
      // The output format is part of the path, so the server only uses this header to format
      // an error, which is then returned as {"error": {"code": 400, "message": "..."}}.
      Accept: 'application/json',
    }
    const expectedContentType = MIME_TYPES[format]
    if (this.method === 'adaptive' || this.method === 'get') {
      const uri = krokiDiagram.getDiagramUri(serverUrl)
      if (uri.length > this.maxUriLength) {
        // The request URI is longer than the max URI length.
        if (this.method === 'get') {
          this.doc
            .getLogger()
            .warn(
              `The diagram URI length (${uri.length}) exceeds kroki-max-uri-length (${this.maxUriLength}). The server may reject the request with a 414 (URI Too Long). Consider using the 'kroki-http-method' attribute set to 'adaptive' or 'post'.`,
            )
          return this.#get(
            uri,
            `${serverUrl}/${type}/${format}`,
            headers,
            encoding,
            expectedContentType,
          )
        }
        return this.#post(krokiDiagram, headers, encoding, expectedContentType)
      }
      return this.#get(
        uri,
        `${serverUrl}/${type}/${format}`,
        headers,
        encoding,
        expectedContentType,
      )
    }
    return this.#post(krokiDiagram, headers, encoding, expectedContentType)
  }

  /**
   * Sends a POST request to Kroki, with the diagram source as a plain text body and the diagram
   * options as query parameters.
   *
   * @param {KrokiDiagram} krokiDiagram - Diagram to render.
   * @param {Object<string, string>} headers - Request headers.
   * @param {BufferEncoding|null} encoding - Encoding for the response body.
   * @param {string} [expectedContentType] - Expected content type of the response.
   * @returns {Promise<string>} Rendered diagram content.
   */
  async #post(krokiDiagram, headers, encoding, expectedContentType) {
    const { type, format, text, opts } = krokiDiagram
    const queryString = optionsQueryString(opts)
    const uri = `${this.getServerUrl()}/${type}/${format}${queryString}`
    if (queryString && uri.length > this.maxUriLength) {
      // The diagram source is in the body, so only the diagram options can make the URI that long.
      this.doc
        .getLogger()
        .warn(
          `The request URI length (${uri.length}) exceeds kroki-max-uri-length (${this.maxUriLength}) because of the diagram options. The server may reject the request with a 414 (URI Too Long).`,
        )
    }
    return this.httpClient.post(
      uri,
      text,
      { ...headers, 'Content-Type': 'text/plain' },
      encoding,
      expectedContentType,
    )
  }

  /**
   * Sends a GET request to Kroki.
   * The request URI contains the encoded diagram, which can be several kilobytes long,
   * so it's replaced by `displayUri` in the error message.
   *
   * @param {string} uri - Request URI, including the encoded diagram.
   * @param {string} displayUri - URI identifying the request in an error message.
   * @param {Object<string, string>} headers - Request headers.
   * @param {BufferEncoding|null} encoding - Encoding for the response body.
   * @param {string} [expectedContentType] - Expected content type of the response.
   * @returns {Promise<string>} Rendered diagram content.
   */
  async #get(uri, displayUri, headers, encoding, expectedContentType) {
    try {
      return await this.httpClient.get(
        uri,
        headers,
        encoding,
        expectedContentType,
      )
    } catch (err) {
      if (err instanceof HttpError && err.url === uri) {
        throw err.withUrl(displayUri)
      }
      // an error raised by a custom HTTP client
      if (typeof err?.message === 'string' && err.message.includes(uri)) {
        throw new Error(err.message.replaceAll(uri, displayUri), {
          cause: err,
        })
      }
      throw err
    }
  }

  /**
   * Returns the Kroki server URL, falling back to `https://kroki.io` when the
   * `kroki-server-url` document attribute is not set.
   * Trailing slashes are removed.
   *
   * @returns {string} Kroki server base URL, without trailing slashes.
   */
  getServerUrl() {
    return (
      attrValue(this.doc.getAttribute('kroki-server-url')) || 'https://kroki.io'
    ).replace(/\/+$/, '')
  }
}

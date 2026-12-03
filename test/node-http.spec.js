/* global describe it */
const httpClient = require('../src/http/node-http.js')
const baseHttpClient = require('../src/http/http-client.js')
const nodeFs = require('../src/node-fs.js')
const { Worker } = require('node:worker_threads')
const ospath = require('node:path')
const chai = require('chai')
const expect = chai.expect

/**
 * @returns {Promise<{}>}
 */
async function startServer (name) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(ospath.join(__dirname, name))
    worker.on('message', (msg) => {
      resolve({
        worker,
        port: msg.port
      })
    })
    worker.on('error', reject)
  })
}

// headers always sent by unxhr
const DEFAULT_HEADER_NAMES = ['accept', 'connection', 'host', 'user-agent']

describe('Synchronous HTTP client (unxhr)', function () {
  it('should return throw error when the server returns a 500', async () => {
    const { worker, port } = await startServer('500-server.js')
    try {
      httpClient.get(`http://localhost:${port}`, {}, 'utf8')
      expect.fail('it should throw an error when the server returns a 500')
    } catch (err) {
      // it should include the response from the server in the error message
      expect(err.message).to.contains('500 Something went bad!')
    } finally {
      await worker.terminate()
    }
  })
  it('should return throw an error when the server returns an empty response', async () => {
    const { worker, port } = await startServer('204-server.js')
    try {
      httpClient.get(`http://localhost:${port}`, {}, 'utf8')
      expect.fail('it should throw an error when the server returns an empty response')
    } catch (err) {
      expect(err.message).to.contains('server returns an empty response')
    } finally {
      await worker.terminate()
    }
  })
  for (const method of ['get', 'post']) {
    it(`should send the request headers using the ${method} method`, async () => {
      const { worker, port } = await startServer('echo-headers-server.js')
      try {
        const headers = { 'X-Custom-Header': 'dark', Referer: 'asciidoctor/kroki.js' }
        const uri = `http://localhost:${port}`
        const response = method === 'get'
          ? httpClient.get(uri, headers, 'utf8')
          : httpClient.post(uri, 'diagram', headers, 'utf8')
        const receivedHeaders = JSON.parse(response)
        expect(receivedHeaders['x-custom-header']).to.equal('dark')
        expect(receivedHeaders.referer).to.equal('asciidoctor/kroki.js')
      } finally {
        await worker.terminate()
      }
    })
  }
  it('should not send any header when the headers are undefined', async () => {
    const { worker, port } = await startServer('echo-headers-server.js')
    try {
      const receivedHeaders = JSON.parse(httpClient.get(`http://localhost:${port}`, undefined, 'utf8'))
      expect(Object.keys(receivedHeaders).sort()).to.deep.equal(DEFAULT_HEADER_NAMES)
    } finally {
      await worker.terminate()
    }
  })
})

describe('HTTP client in a browser (XMLHttpRequest without setDisableHeaderCheck)', function () {
  // minimal XMLHttpRequest, as implemented by browsers (i.e., the header check cannot be disabled)
  class BrowserXMLHttpRequest {
    static instances = []

    constructor () {
      this.requestHeaders = {}
      this.status = 200
      this.responseText = 'ok'
      BrowserXMLHttpRequest.instances.push(this)
    }

    open (method, uri, async) {
      this.method = method
      this.uri = uri
    }

    setRequestHeader (name, value) {
      this.requestHeaders[name] = value
    }

    addEventListener (name, listener) {
      this.onload = listener
    }

    send (body) {
      this.body = body
      this.onload()
    }
  }

  for (const method of ['get', 'post']) {
    it(`should not set the Referer header using the ${method} method`, () => {
      BrowserXMLHttpRequest.instances.length = 0
      const headers = { 'X-Custom-Header': 'dark', Referer: 'asciidoctor/kroki.js', referer: 'lowercase' }
      const response = method === 'get'
        ? baseHttpClient.get(BrowserXMLHttpRequest, 'http://localhost', headers, 'utf8')
        : baseHttpClient.post(BrowserXMLHttpRequest, 'http://localhost', 'diagram', headers, 'utf8')
      expect(response).to.equal('ok')
      expect(BrowserXMLHttpRequest.instances).to.have.lengthOf(1)
      expect(BrowserXMLHttpRequest.instances[0].method).to.equal(method.toUpperCase())
      expect(BrowserXMLHttpRequest.instances[0].requestHeaders).to.deep.equal({ 'X-Custom-Header': 'dark' })
    })
  }
})

describe('Node.js file system (remote resources)', function () {
  it('should not send any extra header when reading a remote resource', async () => {
    const { worker, port } = await startServer('echo-headers-server.js')
    try {
      for (const args of [[], ['utf8'], ['binary']]) {
        const receivedHeaders = JSON.parse(nodeFs.read(`http://localhost:${port}/alice.puml`, ...args))
        expect(Object.keys(receivedHeaders).sort()).to.deep.equal(DEFAULT_HEADER_NAMES)
      }
    } finally {
      await worker.terminate()
    }
  })
  it('should read a remote resource using the binary encoding', async () => {
    const { worker, port } = await startServer('binary-server.js')
    try {
      const data = nodeFs.read(`http://localhost:${port}/image.png`, 'binary')
      expect(Buffer.from(data, 'binary')).to.deep.equal(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xc3, 0xa9]))
    } finally {
      await worker.terminate()
    }
  })
})

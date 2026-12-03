/* global it, describe, mocha, chai, XMLHttpRequest, AsciidoctorKroki, mochaOpts, krokiStub, pako, base64js */
import Asciidoctor from '../../node_modules/@asciidoctor/core/dist/browser/asciidoctor.js'

const httpGet = (uri, encoding = 'utf8') => {
  let data = ''
  let status = -1
  try {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', uri, false)
    if (encoding === 'binary') {
      xhr.responseType = 'arraybuffer'
    }
    xhr.addEventListener('load', function () {
      status = this.status
      if (status === 200 || status === 0) {
        if (encoding === 'binary') {
          const arrayBuffer = xhr.response
          const byteArray = new Uint8Array(arrayBuffer)
          for (let i = 0; i < byteArray.byteLength; i++) {
            data += String.fromCharCode(byteArray[i])
          }
        } else {
          data = this.responseText
        }
      }
    })
    xhr.send()
  } catch (e) {
    throw new Error(`Error reading file: ${uri}; reason: ${e.message}`)
  }
  // assume that no data means it doesn't exist
  if (status === 404 || !data) {
    throw new Error(`No such file: ${uri}`)
  }
  return data
}

(async () => {
  let reporter
  if (typeof mochaOpts === 'function') {
    reporter = await mochaOpts().reporter
  } else {
    reporter = 'html'
  }
  mocha.setup({
    ui: 'bdd',
    checkLeaks: false,
    reporter
  })

  const expect = chai.expect
  const asciidoctor = Asciidoctor({ runtime: { platform: 'browser' } })
  const parts = window.location.href.split('/') // break the string into an array
  parts.pop()
  parts.pop()
  parts.pop()
  const baseDir = parts.join('/')
  function encodeText (text) {
    const buffer = pako.deflate(text, { level: 9 })
    return base64js.fromByteArray(buffer)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  }

  describe('Conversion', () => {
    describe('When extension is registered', () => {
      it('should convert a diagram to an image', () => {
        const input = `
[plantuml,alice-bob,png,role=sequence]
....
alice -> bob
....
`
        const registry = asciidoctor.Extensions.create()
        AsciidoctorKroki.register(registry)
        const html = asciidoctor.convert(input, { extension_registry: registry })
        expect(html).to.contain('https://kroki.io/plantuml/png/eNpLzMlMTlXQtVNIyk8CABoDA90=')
        expect(html).to.contain('<div class="imageblock sequence kroki-format-png kroki">')
      })
      it('should convert a diagram with an absolute path to an image', () => {
        const input = `plantuml::${baseDir}/test/fixtures/alice.puml[svg,role=sequence]`
        const registry = asciidoctor.Extensions.create()
        AsciidoctorKroki.register(registry, {
          vfs: {
            read: (path, encoding = 'utf8') => {
              return httpGet(path, encoding)
            },
            exists: (_) => {
              return false
            },
            add: (_) => {
              // no-op
            },
            parse: (path) => ({
              dir: path.substring(0, path.lastIndexOf('/') - 1),
              path
            })
          }
        })
        const text = httpGet(`${baseDir}/test/fixtures/alice.puml`, 'utf8')
        const html = asciidoctor.convert(input, { extension_registry: registry })
        expect(html).to.contain(`<img src="https://kroki.io/plantuml/svg/${encodeText(text)}" alt="Diagram">`)
      }).timeout(5000)
      it('should convert a diagram with a relative path to an image', () => {
        const input = 'plantuml::../fixtures/alice.puml[svg,role=sequence]'
        const registry = asciidoctor.Extensions.create()
        AsciidoctorKroki.register(registry, {
          vfs: {
            read: (path, encoding = 'utf8') => {
              return httpGet(path, encoding)
            },
            exists: (_) => {
              return false
            },
            add: (_) => {
              // no-op
            },
            parse: (path) => ({
              dir: path.substring(0, path.lastIndexOf('/') - 1),
              path
            })
          }
        })
        const text = httpGet(`${baseDir}/test/fixtures/alice.puml`, 'utf8')
        const html = asciidoctor.convert(input, { extension_registry: registry })
        expect(html).to.contain(`<img src="https://kroki.io/plantuml/svg/${encodeText(text)}" alt="Diagram">`)
      }).timeout(5000)
    })
    // the stub server is started by the test runner (run.js), it's not available when the page is opened manually
    const describeWithKrokiStub = typeof krokiStub === 'function' ? describe : describe.skip
    describeWithKrokiStub('When the diagram is fetched from a Kroki server on another origin', () => {
      for (const method of ['get', 'post']) {
        it(`should fetch a text diagram using the ${method} method without a CORS preflight request`, async () => {
          const { url } = await krokiStub('reset')
          const input = `
:kroki-server-url: ${url}
:kroki-http-method: ${method}

[plantuml,alice-bob,txt,theme=dark]
....
alice -> bob
....
`
          const registry = asciidoctor.Extensions.create()
          AsciidoctorKroki.register(registry)
          const html = asciidoctor.convert(input, { extension_registry: registry })
          const { requests } = await krokiStub()
          expect(requests.map((request) => request.method)).to.deep.equal([method.toUpperCase()])
          const request = requests[0]
          expect(request.url).to.contain('?theme=dark')
          // only CORS-safelisted request headers must be set, otherwise the browser sends a preflight request
          expect(request.headers).to.not.have.any.keys('0', 'referer', 'access-control-request-headers')
          expect(Object.keys(request.headers).filter((name) => name.startsWith('kroki-'))).to.deep.equal([])
          expect(html).to.contain('<pre>alice -&gt; bob (stub)</pre>')
        })
      }
    })
  })

  mocha.run(function (failures) {
    if (failures > 0) {
      console.error('%d failures', failures)
    }
  })
})().catch(err => {
  console.error('Unable to start the browser tests suite', { message: err.message })
})

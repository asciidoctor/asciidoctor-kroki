import assert from 'node:assert'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import ospath, { dirname } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  convert,
  convertFile,
  Extensions,
  LoggerManager,
  load,
  loadFile,
  MemoryLogger,
} from '@asciidoctor/core'
import pako from 'pako'
import sinon from 'sinon'
import { GenericContainer } from 'testcontainers'
import http from '../../src/http-client.js'
import { register } from '../../src/index.js'
import { KROKI_IMAGE } from '../kroki-image.js'
import {
  assertContains,
  deleteDirWithFiles,
  fixturePath,
  readFixture,
} from './utils.js'

let container
let krokiServerUrl

const __dirname = dirname(fileURLToPath(import.meta.url))

describe('Conversion', () => {
  function encode(file) {
    const text = fs.readFileSync(file, 'utf8')
    return encodeText(text)
  }

  function encodeText(text) {
    const data = Buffer.from(text, 'utf8')
    const compressed = pako.deflate(data, { level: 9 })
    return Buffer.from(compressed)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  }

  function getDiagramFromHTML(html) {
    const rx = new RegExp(`(?<="${krokiServerUrl}/plantuml/svg/)[^"]+`, 'g')
    const diagrams = html.match(rx)
    if (diagrams) {
      return pako.inflate(Buffer.from(diagrams[0], 'base64'), { to: 'string' })
    }
  }

  describe('When extension is registered', { timeout: 120000 }, () => {
    if (os.platform() !== 'win32') {
      let originalXdgCacheHome
      let tempCacheDir

      before(
        async () => {
          // Diagrams without an explicit name are written to a file named after the diagram URL,
          // which contains the port of the Kroki container. Docker often reuses ports, so a file
          // left by a previous run (possibly with another Kroki version) would be reused.
          // fs.rmSync doesn't expand globs, so the directory itself is removed.
          fs.rmSync(
            ospath.join(__dirname, '..', '..', '.asciidoctor', 'kroki'),
            {
              recursive: true,
              force: true,
            },
          )
          container = await new GenericContainer(KROKI_IMAGE)
            .withExposedPorts(8000)
            .start()
          krokiServerUrl = `http://${container.getHost()}:${container.getMappedPort(8000)}`
          // The persistent cache (see cache.js) defaults to $XDG_CACHE_HOME/kroki
          // (or ~/.cache/kroki); point it at a throwaway directory here so this real
          // end-to-end conversion suite never touches the developer's actual cache.
          originalXdgCacheHome = process.env.XDG_CACHE_HOME
          tempCacheDir = fs.mkdtempSync(
            ospath.join(os.tmpdir(), 'kroki-extension-test-cache-'),
          )
          process.env.XDG_CACHE_HOME = tempCacheDir
        },
        // pulling the Kroki image alone can take more than a minute on CI runners
        { timeout: 180000 },
      )

      after(
        async () => {
          await container.stop()
          if (originalXdgCacheHome === undefined) {
            delete process.env.XDG_CACHE_HOME
          } else {
            process.env.XDG_CACHE_HOME = originalXdgCacheHome
          }
          fs.rmSync(tempCacheDir, { recursive: true, force: true })
        },
        { timeout: 60000 },
      )
      test('generates a Kroki URL for an inline block and applies the CSS role class', async () => {
        const input = `
[plantuml,alice-bob,svg,role=sequence]
....
alice -> bob
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/eNpLzMlMTlXQtVNIyk8CABoDA90=`,
        )
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('excludes layout attributes (width, float, align) from the Kroki query string', async () => {
        const input = `
[plantuml,alice-bob,svg,role=sequence,width=100,format=svg,link=https://asciidoc.org/,align=center,float=right,theme=bluegray]
....
alice -> bob: hello
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: { 'kroki-server-url': krokiServerUrl },
        })
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/eNpLzMlMTlXQtVNIyk-yUshIzcnJBwA9iwZL?theme=bluegray`,
        )
        assertContains(
          html,
          '<div class="imageblock right text-center sequence kroki-format-svg kroki">',
        )
      })
      test('reads and encodes a block macro file referenced by an absolute path', async () => {
        const file = fixturePath('alice.puml')
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: { 'kroki-server-url': krokiServerUrl },
        })
        assertContains(html, `${krokiServerUrl}/plantuml/svg/${encode(file)}`)
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('inlines !include paths resolved relative to base_dir', async () => {
        const file = fixturePath('plantuml', 'alice-with-styles.puml')
        const diagramText = fs
          .readFileSync(file, 'utf8')
          .replace(
            /^!include (.*)\r?\n/m,
            `${fs.readFileSync(
              fixturePath('plantuml', 'styles', 'general.iuml'),
              'utf8',
            )}\n`,
          )
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          base_dir: fixturePath(),
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/${encodeText(diagramText)}`,
        )
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('inlines !include paths resolved relative to the diagram file directory', async () => {
        const file = fixturePath('plantuml', 'hello.puml')
        const diagramText = fs
          .readFileSync(file, 'utf8')
          .replace(
            /^!include (.*)\r?\n/m,
            `${fs.readFileSync(
              fixturePath('plantuml', 'styles', 'general.iuml'),
              'utf8',
            )}\n`,
          )
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          base_dir: fixturePath(),
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/${encodeText(diagramText)}`,
        )
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('resolves !include from a single directory in kroki-plantuml-include-paths', async () => {
        const file = fixturePath(
          'plantuml',
          'diagrams',
          'hello-with-style.puml',
        )
        const diagramText = fs
          .readFileSync(file, 'utf8')
          .replace(
            /^!include (.*)\r?\n/m,
            fs.readFileSync(
              fixturePath('plantuml', 'styles', 'general.iuml'),
              'utf8',
            ) +
              '\n' +
              fs.readFileSync(
                fixturePath('plantuml', 'styles', 'note.iuml'),
                'utf8',
              ) +
              '\n' +
              fs.readFileSync(
                fixturePath('plantuml', 'styles', 'sequence.iuml'),
                'utf8',
              ) +
              '\n',
          )
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-plantuml-include-paths': fixturePath('plantuml', 'styles'),
            'kroki-server-url': krokiServerUrl,
          },
          base_dir: fixturePath(),
        })
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/${encodeText(diagramText)}`,
        )
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('resolves !include from multiple directories in kroki-plantuml-include-paths', async () => {
        const file = fixturePath(
          'plantuml',
          'diagrams',
          'hello-with-base-and-note.puml',
        )
        const diagramText = fs
          .readFileSync(file, 'utf8')
          .replace(
            /^!include base.iuml\r?\n/m,
            `${fs.readFileSync(
              fixturePath('plantuml', 'include', 'base.iuml'),
              'utf8',
            )}\n`,
          )
          .replace(
            /^!include note.iuml\r?\n/m,
            `${fs.readFileSync(
              fixturePath('plantuml', 'styles', 'note.iuml'),
              'utf8',
            )}\n`,
          )
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-plantuml-include-paths':
              fixturePath('plantuml', 'styles') +
              ospath.delimiter +
              fixturePath('plantuml', 'include'),
            'kroki-server-url': krokiServerUrl,
          },
          base_dir: fixturePath(),
        })
        const encoded = encodeText(diagramText)
        assertContains(html, `${krokiServerUrl}/plantuml/svg/${encoded}`)
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('fetches and saves image at a hashed path for a block macro with relative target', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

plantuml::test/fixtures/alice.puml[png,role=sequence]
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        const file = fixturePath('alice.puml')
        const hash = createHash('sha256')
          .update(`${krokiServerUrl}/plantuml/png/${encode(file)}`)
          .digest('hex')
        assertContains(
          html,
          `<img src=".asciidoctor/kroki/diag-${hash}.png" alt="Diagram">`,
        )
      })
      test('prepends the kroki-plantuml-include file content to the diagram text', async () => {
        const file = fixturePath('alice.puml')
        const config = fixturePath('plantuml', 'include', 'base.iuml')
        const input = `plantuml::${file}[svg,role=sequence]`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-plantuml-include': config,
            'kroki-server-url': krokiServerUrl,
          },
        })
        const diagramText = getDiagramFromHTML(html)
        assertContains(diagramText, 'skinparam BackgroundColor black')
        assertContains(diagramText, 'alice -> bob')
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('resolves a block macro relative path in a document loaded from disk', async () => {
        const registry = Extensions.create()
        register(registry)
        const macroFile = fixturePath('alice.puml')
        const html = await (
          await loadFile(fixturePath('macro', 'doc.adoc'), {
            extension_registry: registry,
            safe: 'unsafe',
            attributes: {
              'kroki-server-url': krokiServerUrl,
            },
          })
        ).convert()
        assertContains(
          html,
          `${krokiServerUrl}/plantuml/svg/${encode(macroFile)}`,
        )
        assertContains(
          html,
          '<div class="imageblock sequence kroki-format-svg kroki">',
        )
      })
      test('embeds the fetched SVG as a base64 data URI when kroki-data-uri is set', async () => {
        const registry = Extensions.create()
        register(registry)
        const html = await convert(
          fs.readFileSync(fixturePath('fetch', 'doc.adoc')),
          {
            attributes: {
              'kroki-data-uri': '',
              'kroki-server-url': krokiServerUrl,
            },
            extension_registry: registry,
            safe: 'unsafe',
          },
        )
        assertContains(
          html,
          '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d',
        )
      })
      test('writes fetched images to imagesdir when kroki-fetch-diagram is set', async () => {
        const registry = Extensions.create()
        register(registry)
        const doc = await convertFile(fixturePath('fetch', 'doc.adoc'), {
          extension_registry: registry,
          safe: 'unsafe',
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        fs.unlinkSync(doc.getAttributes().outfile)
        const imageLocation = ospath.join(
          doc.baseDir,
          doc.getAttributes().imagesdir,
        )
        try {
          const files = await fsPromises.readdir(imageLocation)
          assert.strictEqual(files.length, 1)
        } finally {
          deleteDirWithFiles(imageLocation)
        }
      })
      test('falls back to a Kroki URL instead of fetching when safe mode is "secure"', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

[plantuml,hello-world,svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'secure', // default value
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `<img src="${krokiServerUrl}/plantuml/svg/eNrzSM3JyVfQtVMIzy_KSQEAIiQEqA==" alt="hello-world">`,
        )
      })
      test('saves the fetched image using the block target as base filename', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

[plantuml,hello-world,svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          '<img src=".asciidoctor/kroki/hello-world.svg" alt="hello-world">',
        )
      })
      test('generates a diag-<hash> filename when the block target is empty', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

[plantuml,"",svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(html, '<img src=".asciidoctor/kroki/diag-')
      })
      test('saves the fetched image to imagesoutdir and references it via imagesdir', async () => {
        const input = `
[plantuml,"",svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
            imagesoutdir: '.asciidoctor/kroki/images',
            imagesdir: '../images',
          },
          to_dir: '.asciidoctor/kroki/relative',
          to_file: 'relative.html',
          standalone: false,
          mkdirs: true,
        })
        const html = fs.readFileSync(
          ospath.join(
            __dirname,
            '..',
            '..',
            '.asciidoctor',
            'kroki',
            'relative',
            'relative.html',
          ),
          'utf8',
        )
        const hash = createHash('sha256')
          .update(
            `${krokiServerUrl}/plantuml/svg/${encodeText('Hello -> World')}`,
          )
          .digest('hex')
        assertContains(
          html,
          `<img src="../images/diag-${hash}.svg" alt="Diagram">`,
        )
      })
      test('automatically points imagesdir at imagesoutdir without a manual imagesdir attribute (#373)', async () => {
        const input = `
[plantuml,"",svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
            imagesoutdir: '.asciidoctor/kroki/auto-images',
          },
          to_dir: '.asciidoctor/kroki/auto-relative',
          to_file: 'auto-relative.html',
          standalone: false,
          mkdirs: true,
        })
        const html = fs.readFileSync(
          ospath.join(
            __dirname,
            '..',
            '..',
            '.asciidoctor',
            'kroki',
            'auto-relative',
            'auto-relative.html',
          ),
          'utf8',
        )
        const hash = createHash('sha256')
          .update(
            `${krokiServerUrl}/plantuml/svg/${encodeText('Hello -> World')}`,
          )
          .digest('hex')
        // No `imagesdir` attribute was set at all — the extension derives it from
        // `imagesoutdir` relative to `to_dir`, so the HTML reference lands on the
        // same file that was actually written to disk.
        assertContains(
          html,
          `<img src="../auto-images/diag-${hash}.svg" alt="Diagram">`,
        )
        const imageFile = ospath.join(
          __dirname,
          '..',
          '..',
          '.asciidoctor',
          'kroki',
          'auto-images',
          `diag-${hash}.svg`,
        )
        assert.ok(fs.existsSync(imageFile))
      })
      test('saves the fetched image at the root of to_dir when imagesdir is not set', async () => {
        const input = `
[plantuml,"",svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
          to_dir: '.asciidoctor/kroki/to_dir',
          to_file: 'to-dir-option.html',
          standalone: false,
          mkdirs: true,
        })
        const html = fs.readFileSync(
          ospath.join(
            __dirname,
            '..',
            '..',
            '.asciidoctor',
            'kroki',
            'to_dir',
            'to-dir-option.html',
          ),
          'utf8',
        )
        const hash = createHash('sha256')
          .update(
            `${krokiServerUrl}/plantuml/svg/${encodeText('Hello -> World')}`,
          )
          .digest('hex')
        assertContains(html, `<img src="diag-${hash}.svg" alt="Diagram">`)
      })
      test('saves the fetched image inside imagesdir relative to to_dir', async () => {
        const input = `
[plantuml,"",svg,role=sequence]
....
Hello -> World
....
`
        const registry = Extensions.create()
        register(registry)
        await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
            imagesdir: 'img',
          },
          to_dir: '.asciidoctor/kroki/to_dir',
          to_file: 'to-dir-option-with-imagedir-attr.html',
          standalone: false,
          mkdirs: true,
        })
        const html = fs.readFileSync(
          ospath.join(
            __dirname,
            '..',
            '..',
            '.asciidoctor',
            'kroki',
            'to_dir',
            'to-dir-option-with-imagedir-attr.html',
          ),
          'utf8',
        )
        const hash = createHash('sha256')
          .update(
            `${krokiServerUrl}/plantuml/svg/${encodeText('Hello -> World')}`,
          )
          .digest('hex')
        assertContains(html, `<img src="img/diag-${hash}.svg" alt="Diagram">`)
      })
      test('substitutes document attributes in diagram text when subs=+attributes', async () => {
        const input = `
:action: generates

[blockdiag,block-diag,svg,subs=+attributes]
----
blockdiag {
  Kroki -> {action} -> "Block diagrams";
  Kroki -> is -> "very easy!";

  Kroki [color = "greenyellow"];
  "Block diagrams" [color = "pink"];
  "very easy!" [color = "orange"];
}
----
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `<img src="${krokiServerUrl}/blockdiag/svg/eNpdzDEKQjEQhOHeU4zpPYFoYesRxGJ9bwghMSsbUYJ4d10UCZbDfPynolOek0Q8FsDeNCestoisNLmy-Qg7R3Blcm5hPcr0ITdaB6X15fv-_YdJixo2CNHI2lmK3sPRA__RwV5SzV80ZAegJjXSyfMFptc71w==" alt="block-diag">`,
        )
      })
      test('expands document attributes in the block macro target path', async () => {
        const input = `
:fixtures-dir: test/fixtures
:imagesdir: .asciidoctor/kroki

plantuml::{fixtures-dir}/alice.puml[svg,role=sequence]
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-fetch-diagram': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        const file = fixturePath('alice.puml')
        const hash = createHash('sha256')
          .update(`${krokiServerUrl}/plantuml/svg/${encode(file)}`)
          .digest('hex')
        assertContains(
          html,
          `<img src=".asciidoctor/kroki/diag-${hash}.svg" alt="Diagram">`,
        )
      })
      test('makes a single HTTP request for identical diagrams with a generated filename', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

[plantuml,"",svg,role=sequence]
....
AsciiDoc -> HTML5: convert
....
`
        sinon.spy(http, 'get')
        try {
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            safe: 'safe',
            extension_registry: registry,
            attributes: {
              'kroki-fetch-diagram': true,
              'kroki-server-url': krokiServerUrl,
            },
          })
          const hash = createHash('sha256')
            .update(
              `${krokiServerUrl}/plantuml/svg/${encodeText('AsciiDoc -> HTML5: convert')}`,
            )
            .digest('hex')
          assertContains(
            html,
            `<img src=".asciidoctor/kroki/diag-${hash}.svg" alt="Diagram">`,
          )
          assert.ok(
            http.get.callCount <= 1,
            'http.get should be called only once!',
          )
        } finally {
          http.get.restore()
        }
      })
      test('renders the diagram as ASCII art in a preformatted block when format is txt', async () => {
        const input = `
[plantuml,format=txt]
....
Bob->Alice : hello
....
`
        sinon.spy(http, 'get')
        try {
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            extension_registry: registry,
            attributes: {
              'kroki-server-url': krokiServerUrl,
            },
          })
          assertContains(
            html,
            '<pre>,---.   ,-----.\n' +
              '|Bob|   |Alice|\n' +
              "`-+-'   `--+--'\n" +
              '  | hello  |\n' +
              '  |-------&gt;|\n' +
              '  |        |\n' +
              ',-+-.   ,--+--.\n' +
              '|Bob|   |Alice|\n' +
              "`---'   `-----'</pre>",
          )
          assert.ok(http.get.calledOnce)
        } finally {
          http.get.restore()
        }
      })
      test('embeds SVG as a data URI when allow-uri-read and data-uri are set', async () => {
        const input = `
:imagesdir: .asciidoctor/kroki

vegalite::test/fixtures/chart.vlite[svg,role=chart]
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'data-uri': true,
            'allow-uri-read': true,
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz',
        )
      })
      test('generates the correct Kroki URL for PacketDiag syntax', async () => {
        const input = `
[packetdiag]
....
packetdiag {
  colwidth = 32;
  node_height = 72;

  0-15: Source Port;
  16-31: Destination Port;
  32-63: Sequence Number;
  64-95: Acknowledgment Number;
  96-99: Data Offset;
  100-105: Reserved;
  106: URG [rotate = 270];
  107: ACK [rotate = 270];
  108: PSH [rotate = 270];
  109: RST [rotate = 270];
  110: SYN [rotate = 270];
  111: FIN [rotate = 270];
  112-127: Window;
  128-143: Checksum;
  144-159: Urgent Pointer;
  160-191: (Options and Padding);
  192-223: data [colheight = 3];
}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/packetdiag/svg/eNptkU9Pg0AQxe9-ijnqYRN2QSgYD6bGPzFpCW1jTGPMyk5hQ9mtsMjB-N0dIGk8cH2_mXkzb04yr9ApLQv4uQDI7bHXypVwC764IcFYhR8l6qJ0pEWkkegxfp3AxnZNjpDaxg2VPGQ-T-AeW6eNdNqaM_IFC31qwK8ODbWsuvoTm4GEAYtp1F1eGdsfURU1GvePxyGLYxoqnYT14dDiZOXRBh71Zdhi841qEsMEdtkj7BvrpENaV0Te-4Qi8li-zKJFAunmaRaRc7bZziHu0Tlvq1lEITw8zyPBuKBVXrVRth8lsWA8oGyWJeZV29WjGAQUMJnvmmKII7XauCkPHtLlMTlcrk9DxC1IoyCVSmlTXI0VsWBC0EQ1ZLanh56_59MWv39OCoi9`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for RackDiag syntax', async () => {
        const input = `
[rackdiag]
....
rackdiag {
  16U;
  1: UPS [2U];
  3: DB Server;
  4: Web Server;
  5: Web Server;
  6: Web Server;
  7: Load Balancer;
  8: L3 Switch;
}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/rackdiag/svg/eNorSkzOTslMTFeo5lJQMDQLtQZRVgqhAcEK0UahsSCusZWCi5NCcGpRWWoRiG9ipRCemoQkYIouYIYuYG6l4JOfmKLglJiTmJcMEbMAihkrBJdnliRnWHPVAgDhXSWB`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for Vega syntax', async () => {
        const input = `
[vega]
....
{
  "$schema": "https://vega.github.io/schema/vega/v5.json",
  "width": 400,
  "height": 200,
  "padding": 5,

  "data": [
    {
      "name": "table",
      "values": [
        {"category": "A", "amount": 28},
        {"category": "B", "amount": 55},
        {"category": "C", "amount": 43},
        {"category": "D", "amount": 91},
        {"category": "E", "amount": 81},
        {"category": "F", "amount": 53},
        {"category": "G", "amount": 19},
        {"category": "H", "amount": 87}
      ]
    }
  ],

  "signals": [
    {
      "name": "tooltip",
      "value": {},
      "on": [
        {"events": "rect:mouseover", "update": "datum"},
        {"events": "rect:mouseout",  "update": "{}"}
      ]
    }
  ],

  "scales": [
    {
      "name": "xscale",
      "type": "band",
      "domain": {"data": "table", "field": "category"},
      "range": "width",
      "padding": 0.05,
      "round": true
    },
    {
      "name": "yscale",
      "domain": {"data": "table", "field": "amount"},
      "nice": true,
      "range": "height"
    }
  ],

  "axes": [
    { "orient": "bottom", "scale": "xscale" },
    { "orient": "left", "scale": "yscale" }
  ],

  "marks": [
    {
      "type": "rect",
      "from": {"data":"table"},
      "encode": {
        "enter": {
          "x": {"scale": "xscale", "field": "category"},
          "width": {"scale": "xscale", "band": 1},
          "y": {"scale": "yscale", "field": "amount"},
          "y2": {"scale": "yscale", "value": 0}
        },
        "update": {
          "fill": {"value": "steelblue"}
        },
        "hover": {
          "fill": {"value": "red"}
        }
      }
    },
    {
      "type": "text",
      "encode": {
        "enter": {
          "align": {"value": "center"},
          "baseline": {"value": "bottom"},
          "fill": {"value": "#333"}
        },
        "update": {
          "x": {"scale": "xscale", "signal": "tooltip.category", "band": 0.5},
          "y": {"scale": "yscale", "signal": "tooltip.amount", "offset": -2},
          "text": {"signal": "tooltip.amount"},
          "fillOpacity": [
            {"test": "datum === tooltip", "value": 0},
            {"value": 1}
          ]
        }
      }
    }
  ]
}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/vega/svg/eNqVVcmSmzAQvfsrKCVHgrE9VGZc5UP23PIBKR8ENKAZgSgQjikX_x5JLELYcpzLMDTv9fq6fVk5DnpfRxnkGO0dlHFe1vv1-gQp9lLCsyb0CFv3AGVdnwLvtWYFciX1D4l5JohPvq_eMyBpxoVhOxhKHMekSIUlcFfSEGMuI_0W_zvORf0V1gLnIONzHFJQrpX5hGkD9QRXFBRhDimrWon_hFwH4Zw1hQr63LkW4GcDGARW4BcD-LSzAr8awJeNFfjNAD7bgd_NHO2hfxjAzYsV-NMM_bEbcEf1lG_Hfio1SQtM6zuDYYxyUi5GI75cpuBIiMKcFJyg4NIpqiDie5FHDewElcyqKYUSlGvxbHJk1HCT2HDBmxMvHbIXFGEKd-o5K4Auh7elsoe4iLU1ZjkmsqrLqNtRoQ5KCNBYWqaG605UuEiVu34_JrveBt_zAw0XA5KueNVAX4h7O-t2kfVD-Q3z19kVJIIh2nXGwwYv-4nP826KWVcElKhQyDhnuYzYJ6ebO5Uxh1NIuAFuR7AOluPq7cbsxhlJTegeJJWIrjswNEBXC0XEYqXUSWDCxoUK5yZhPCsvyyLuT1oRxyN4k6wEJZbUpLQmvL2OtZxaT9vaeOM6-t2En1H10hgVJ4RS5XBko5oD0FC-3PaTqfX9p5sK4rmD1fy51PY4VQ7n2VQfnhqm4nSZ0aMeaLYuxDVQUoAJHcRrQq_rebfb7dD_dNaqpf7Qzi6qN4lKi8X3ggflcu1u0I34xpKkBrlzH7amN9Vp5dDGvu7HrxJHhLfGge9vNYeaT2fcORwOzvRbMZelu6CNXzbd7MPRphl5G1bdX_2bNmU=`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for Vega-Lite syntax', async () => {
        const input = `
[vegalite]
....
{
  "$schema": "https://vega.github.io/schema/vega-lite/v4.json",
  "description": "Horizontally concatenated charts that show different types of discretizing scales.",
  "data": {
    "values": [
      {"a": "A", "b": 28},
      {"a": "B", "b": 55},
      {"a": "C", "b": 43},
      {"a": "D", "b": 91},
      {"a": "E", "b": 81},
      {"a": "F", "b": 53},
      {"a": "G", "b": 19},
      {"a": "H", "b": 87},
      {"a": "I", "b": 52}
    ]
  },
  "hconcat": [
    {
      "mark": "circle",
      "encoding": {
        "y": {
          "field": "b",
          "type": "nominal",
          "sort": null,
          "axis": {
            "ticks": false,
            "domain": false,
            "title": null
          }
        },
        "size": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "quantize"
          }
        },
        "color": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "quantize",
            "zero": true
          },
          "legend": {
            "title": "Quantize"
          }
        }
      }
    },
    {
      "mark": "circle",
      "encoding": {
        "y": {
          "field": "b",
          "type": "nominal",
          "sort": null,
          "axis": {
            "ticks": false,
            "domain": false,
            "title": null
          }
        },
        "size": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "quantile",
            "range": [80, 160, 240, 320, 400]
          }
        },
        "color": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "quantile",
            "scheme": "magma"
          },
          "legend": {
            "format": "d",
            "title": "Quantile"
          }
        }
      }
    },
    {
      "mark": "circle",
      "encoding": {
        "y": {
          "field": "b",
          "type": "nominal",
          "sort": null,
          "axis": {
            "ticks": false,
            "domain": false,
            "title": null
          }
        },
        "size": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "threshold",
            "domain": [30, 70],
            "range": [80, 200, 320]
          }
        },
        "color": {
          "field": "b",
          "type": "quantitative",
          "scale": {
            "type": "threshold",
            "domain": [30, 70],
            "scheme": "viridis"
          },
          "legend": {
            "title": "Threshold"
          }
        }
      }
    }
  ],
  "resolve": {
    "scale": {
      "color": "independent",
      "size": "independent"
    }
  }
}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/vegalite/svg/eNrtVktz2yAQvvtXMEyOqt9pnNz6To-d6c3jA5ZWEg0CF7Ba26P_3gVb2JJSN8mhTWdyMIb92CffCnY9QuiFiXMoGL0hNLd2ZW4GgxIy1s-4zdfLPleD_QYvfSW4hUE57X8zStLI6SdgYs1XlqMAbdwqzbdKWibEhsRKxsyCxF9C4pxpa4jNmSUmVz9IwtMUNEhL7GYFhqgURWgMLN9ymRETMwGmf3DDrItxh3NclUysweB67teE7KjP4A2NCF3ibDyroib0toYuL9vQuxqaTtrQ-xq6HrWhDzU060Afg6-OwU81NLpuQ7fB4FUb-hwMjiuPLHD0m2i-L3Koxe6gSQum75xuzHUsgNYWKchYJVjfUE0v3TSWKEg5iMTpL4Oql7uzcmKpCi6ZaIJGaReJXAvRkLOf3LQcOFM8vnPilAkDURNLVMG4_A1ouRVw8HOCVGFeHRWo4Vt4bHLf10yiE2Z5Ca0MHSnvSaWhiA7_GFashNJ_P65WJbegFeJWr-E04oZpARnI5L7j258C_XI-6d7p_8H0C0v_PUtFhw2aycxtmM-GERm9xmE8xWEyxmE6HC6eJam7afgLy-8oWIZX26OZnSpd-E8qTWh0lvTihfT_C-ltrgHfHaJzpCGf-QR5fjVcnOuK8XDfEM-tF56c3bFZSq45PsDo0y-CryGIhzQFjj4YikpKlMfkOrmGWlIuE1hhEPhqPLbNgUYNMLioetUvacF4MA==`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('inlines a local CSV data.url reference into the Vega-Lite diagram text', async () => {
        const input = `
[vegalite]
....
{
  "$schema": "https://vega.github.io/schema/vega-lite/v4.json",
  "data": {
    "url": "test/fixtures/vegalite-data.csv"
  },
  "encoding": {
    "color": {
      "field": "c",
      "type": "nominal"
    },
    "x": {
      "field": "a",
      "type": "temporal"
    },
    "y": {
      "field": "b",
      "type": "quantitative"
    }
  },
  "mark": "line"
}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          safe: 'safe',
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        const values = readFixture('vegalite-data.csv')
        const text = JSON.stringify({
          $schema: 'https://vega.github.io/schema/vega-lite/v4.json',
          data: {
            values,
            format: {
              type: 'csv',
            },
          },
          encoding: {
            color: {
              field: 'c',
              type: 'nominal',
            },
            x: {
              field: 'a',
              type: 'temporal',
            },
            y: {
              field: 'b',
              type: 'quantitative',
            },
          },
          mark: 'line',
        })
        assertContains(
          html,
          `${krokiServerUrl}/vegalite/svg/${encodeText(text)}`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for WaveDrom syntax', async () => {
        const input = `
[wavedrom]
....
{ signal: [
  { name: "clk",         wave: "p.....|..." },
  { name: "Data",        wave: "x.345x|=.x", data: ["head", "body", "tail", "data"] },
  { name: "Request",     wave: "0.1..0|1.0" },
  {},
  { name: "Acknowledge", wave: "1.....|01." }
]}
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/wavedrom/svg/eNqrVijOTM9LzLFSiOZSUKhWyEvMTbVSUErOyVbSUYCB8sQykGCBHgjUALGSQq0OsnKXxJJEhHqo8go9YxPTihpbvQqgVApQBdAOpYzUxBQgVykpP6USRJckZuaAaJC8UiyasUGphaWpxSVQk6HGGugZ6ukZ1BjqGcBcgarJMTk7L788JzUlPRWoEarJEOJ0A0OQ07liawGPW0Gr`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for BPMN syntax', async () => {
        const input = `
[bpmn]
....
<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
             xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
             xmlns:omgdc="http://www.omg.org/spec/DD/20100524/DC"
             xmlns:omgdi="http://www.omg.org/spec/DD/20100524/DI"
             xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
             expressionLanguage="http://www.w3.org/1999/XPath"
             typeLanguage="http://www.w3.org/2001/XMLSchema"
             targetNamespace=""
             xsi:schemaLocation="http://www.omg.org/spec/BPMN/20100524/MODEL http://www.omg.org/spec/BPMN/2.0/20100501/BPMN20.xsd">
<collaboration id="sid-c0e745ff-361e-4afb-8c8d-2a1fc32b1424">
    <participant id="sid-87F4C1D6-25E1-4A45-9DA7-AD945993D06F" name="Customer" processRef="sid-C3803939-0872-457F-8336-EAE484DC4A04">
    </participant>
</collaboration>
<process id="sid-C3803939-0872-457F-8336-EAE484DC4A04" isClosed="false" isExecutable="false" name="Customer" processType="None">
    <extensionElements/>
    <laneSet id="sid-b167d0d7-e761-4636-9200-76b7f0e8e83a">
        <lane id="sid-57E4FE0D-18E4-478D-BC5D-B15164E93254">
            <flowNodeRef>START_PROCESS</flowNodeRef>
            <flowNodeRef>SCAN_QR_CODE</flowNodeRef>
            <flowNodeRef>SCAN_OK</flowNodeRef>
            <flowNodeRef>sid-E49425CF-8287-4798-B622-D2A7D78EF00B</flowNodeRef>
            <flowNodeRef>END_PROCESS</flowNodeRef>
            <flowNodeRef>sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9</flowNodeRef>
        </lane>
    </laneSet>
    <startEvent id="START_PROCESS" name="Notices&#10;QR code">
        <outgoing>sid-7B791A11-2F2E-4D80-AFB3-91A02CF2B4FD</outgoing>
    </startEvent>
    <task completionQuantity="1" id="SCAN_QR_CODE" isForCompensation="false" name="Scan QR code" startQuantity="1">
        <incoming>sid-4DC479E5-5C20-4948-BCFC-9EC5E2F66D8D</incoming>
        <outgoing>sid-EE8A7BA0-5D66-4F8B-80E3-CC2751B3856A</outgoing>
    </task>
    <exclusiveGateway gatewayDirection="Diverging" id="SCAN_OK" name="Scan successful?&#10;">
        <incoming>sid-EE8A7BA0-5D66-4F8B-80E3-CC2751B3856A</incoming>
        <outgoing>sid-8B820AF5-DC5C-4618-B854-E08B71FB55CB</outgoing>
        <outgoing>sid-337A23B9-A923-4CCE-B613-3E247B773CCE</outgoing>
    </exclusiveGateway>
    <task completionQuantity="1" id="sid-E49425CF-8287-4798-B622-D2A7D78EF00B" isForCompensation="false" name="Open product information in mobile  app" startQuantity="1">
        <incoming>sid-8B820AF5-DC5C-4618-B854-E08B71FB55CB</incoming>
        <outgoing>sid-57EB1F24-BD94-479A-BF1F-57F1EAA19C6C</outgoing>
    </task>
    <endEvent id="END_PROCESS" name="Is informed">
        <incoming>sid-57EB1F24-BD94-479A-BF1F-57F1EAA19C6C</incoming>
    </endEvent>
    <exclusiveGateway gatewayDirection="Converging" id="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9">
        <incoming>sid-7B791A11-2F2E-4D80-AFB3-91A02CF2B4FD</incoming>
        <incoming>sid-337A23B9-A923-4CCE-B613-3E247B773CCE</incoming>
        <outgoing>sid-4DC479E5-5C20-4948-BCFC-9EC5E2F66D8D</outgoing>
    </exclusiveGateway>
    <sequenceFlow id="sid-7B791A11-2F2E-4D80-AFB3-91A02CF2B4FD" sourceRef="START_PROCESS" targetRef="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9"/>
    <sequenceFlow id="sid-EE8A7BA0-5D66-4F8B-80E3-CC2751B3856A" sourceRef="SCAN_QR_CODE" targetRef="SCAN_OK"/>
    <sequenceFlow id="sid-57EB1F24-BD94-479A-BF1F-57F1EAA19C6C" sourceRef="sid-E49425CF-8287-4798-B622-D2A7D78EF00B" targetRef="END_PROCESS"/>
    <sequenceFlow id="sid-8B820AF5-DC5C-4618-B854-E08B71FB55CB" name="No" sourceRef="SCAN_OK" targetRef="sid-E49425CF-8287-4798-B622-D2A7D78EF00B"/>
    <sequenceFlow id="sid-4DC479E5-5C20-4948-BCFC-9EC5E2F66D8D" sourceRef="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9" targetRef="SCAN_QR_CODE"/>
    <sequenceFlow id="sid-337A23B9-A923-4CCE-B613-3E247B773CCE" name="Yes" sourceRef="SCAN_OK" targetRef="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9"/>
</process>
<bpmndi:BPMNDiagram id="sid-74620812-92c4-44e5-949c-aa47393d3830">
    <bpmndi:BPMNPlane bpmnElement="sid-c0e745ff-361e-4afb-8c8d-2a1fc32b1424" id="sid-cdcae759-2af7-4a6d-bd02-53f3352a731d">
        <bpmndi:BPMNShape bpmnElement="sid-87F4C1D6-25E1-4A45-9DA7-AD945993D06F" id="sid-87F4C1D6-25E1-4A45-9DA7-AD945993D06F_gui" isHorizontal="true">
            <omgdc:Bounds height="250.0" width="933.0" x="42.5" y="75.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-84cb49fd-2f7c-44fb-8950-83c3fa153d3b">
                <omgdc:Bounds height="59.142852783203125" width="12.000000000000014" x="47.49999999999999" y="170.42857360839844"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="sid-57E4FE0D-18E4-478D-BC5D-B15164E93254" id="sid-57E4FE0D-18E4-478D-BC5D-B15164E93254_gui" isHorizontal="true">
            <omgdc:Bounds height="250.0" width="903.0" x="72.5" y="75.0"/>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="START_PROCESS" id="START_PROCESS_gui">
            <omgdc:Bounds height="30.0" width="30.0" x="150.0" y="165.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
                <omgdc:Bounds height="22.0" width="46.35714340209961" x="141.8214282989502" y="197.0"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="SCAN_QR_CODE" id="SCAN_QR_CODE_gui">
            <omgdc:Bounds height="80.0" width="100.0" x="352.5" y="140.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-84cb49fd-2f7c-44fb-8950-83c3fa153d3b">
                <omgdc:Bounds height="12.0" width="84.0" x="360.5" y="172.0"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="SCAN_OK" id="SCAN_OK_gui" isMarkerVisible="true">
            <omgdc:Bounds height="40.0" width="40.0" x="550.0" y="160.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
                <omgdc:Bounds height="12.0" width="102.0" x="521.0" y="127.0"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="sid-E49425CF-8287-4798-B622-D2A7D78EF00B" id="sid-E49425CF-8287-4798-B622-D2A7D78EF00B_gui">
            <omgdc:Bounds height="80.0" width="100.0" x="687.5" y="140.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-84cb49fd-2f7c-44fb-8950-83c3fa153d3b">
                <omgdc:Bounds height="36.0" width="83.14285278320312" x="695.9285736083984" y="162.0"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="END_PROCESS" id="END_PROCESS_gui">
            <omgdc:Bounds height="28.0" width="28.0" x="865.0" y="166.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
                <omgdc:Bounds height="11.0" width="62.857147216796875" x="847.5714263916016" y="196.0"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNShape bpmnElement="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9" id="sid-5134932A-1863-4FFA-BB3C-A4B4078B11A9_gui" isMarkerVisible="true">
            <omgdc:Bounds height="40.0" width="40.0" x="240.0" y="160.0"/>
        </bpmndi:BPMNShape>
        <bpmndi:BPMNEdge bpmnElement="sid-EE8A7BA0-5D66-4F8B-80E3-CC2751B3856A" id="sid-EE8A7BA0-5D66-4F8B-80E3-CC2751B3856A_gui">
            <omgdi:waypoint x="452.5" y="180"/>
            <omgdi:waypoint x="550.0" y="180"/>
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge bpmnElement="sid-8B820AF5-DC5C-4618-B854-E08B71FB55CB" id="sid-8B820AF5-DC5C-4618-B854-E08B71FB55CB_gui">
            <omgdi:waypoint x="590.0" y="180"/>
            <omgdi:waypoint x="687.5" y="180"/>
            <bpmndi:BPMNLabel labelStyle="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
                <omgdc:Bounds height="12.048704338048935" width="16.32155963195521" x="597.8850936986571" y="155"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge bpmnElement="sid-7B791A11-2F2E-4D80-AFB3-91A02CF2B4FD" id="sid-7B791A11-2F2E-4D80-AFB3-91A02CF2B4FD_gui">
            <omgdi:waypoint x="180.0" y="180"/>
            <omgdi:waypoint x="240.0" y="180"/>
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge bpmnElement="sid-4DC479E5-5C20-4948-BCFC-9EC5E2F66D8D" id="sid-4DC479E5-5C20-4948-BCFC-9EC5E2F66D8D_gui">
            <omgdi:waypoint x="280.0" y="180"/>
            <omgdi:waypoint x="352.5" y="180"/>
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge bpmnElement="sid-57EB1F24-BD94-479A-BF1F-57F1EAA19C6C" id="sid-57EB1F24-BD94-479A-BF1F-57F1EAA19C6C_gui">
            <omgdi:waypoint x="787.5" y="180.0"/>
            <omgdi:waypoint x="865.0" y="180.0"/>
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge bpmnElement="sid-337A23B9-A923-4CCE-B613-3E247B773CCE" id="sid-337A23B9-A923-4CCE-B613-3E247B773CCE_gui">
            <omgdi:waypoint x="570.5" y="200.0"/>
            <omgdi:waypoint x="570.5" y="269.0"/>
            <omgdi:waypoint x="260.5" y="269.0"/>
            <omgdi:waypoint x="260.5" y="200.0"/>
            <bpmndi:BPMNLabel labelStyle="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
                <omgdc:Bounds height="21.4285888671875" width="12.0" x="550" y="205"/>
            </bpmndi:BPMNLabel>
        </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
    <bpmndi:BPMNLabelStyle id="sid-e0502d32-f8d1-41cf-9c4a-cbb49fecf581">
        <omgdc:Font isBold="false" isItalic="false" isStrikeThrough="false" isUnderline="false" name="Arial" size="11.0"/>
    </bpmndi:BPMNLabelStyle>
    <bpmndi:BPMNLabelStyle id="sid-84cb49fd-2f7c-44fb-8950-83c3fa153d3b">
        <omgdc:Font isBold="false" isItalic="false" isStrikeThrough="false" isUnderline="false" name="Arial" size="12.0"/>
    </bpmndi:BPMNLabelStyle>
</bpmndi:BPMNDiagram>
</definitions>
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/bpmn/svg/eNrNWltz2zYWfu-v0Kgz-wYJVwJw7WR43c00cRw73ek-ZSgSkjmRSJWkYqe_fg91MyRbDtikSfVgSyDP4fedKw6k85f3i_ngk6mboiovhmSEhwNTZlVelLOL4W_vE6SGL1_8dJ6baVEWLdzUDECibC6Gt227PBuP7-7uRtViNqrq2bhZmmwcXL25HFNMMBaUj9-8jeLXw58G9mut4GyyXJR54aonevWkEpDIs9M6osjSEJ7UUDhqeBrDfXMof8fW4hRjMv79zeub7NYsUlSUTZuWmTlSYe6XtWk6679Oy9kqnZmndBGt9fj3q7S9PRJvPy_Nc4KHII6F03pm2st0YZplmoH8Mb2mOGvWgq-rLG3XEdLD64Pn7x3h7f2AsFuheHTf5EMItqyaz9NJVa8fOSjyi2FT5CjDRnIxnSLmEYN4Op0glakc0ZRMM0YnhFMO0h3w82Vat0VWLNOy3csrmfCQRB6iIiaI-1wgHfkS-ZHmQmsWYS8ZDkqwxsUwXDVttTD1cLCsqwz8c22mGy0hU5hpphFWkiIuJGQIYx6K_ZgrHoXcx3sUYwsG0Bof8IKFre49Qifdg6IJ51VjQGaazhvTLcT3Jlu16WRu9osneLyHeLkYXlal2YE0960pu_iL52ZhyrYZby_M09LcmAf7TYgnc5xLZKQH9vMAmIbwQtKbyCk2yiiWbpXu5ffCQsY8iXGEiIo54lJFKAgF_CGCeDzWjApuCa8VTOfV3WWVG7D9i5v3_vX7D1fXb8P45uZ8bF96Rij0Lz-8u_4QQjT2knn7q-vtHbeYa05FCM6iSgI3rVDgUYoi6stIqjjBOHDVF19GfVmuzUsYBxv6YF6PIZ4kPgoCFiKfBxxLFRDi6xP6zsedo3YRu3X69iNUrLqNP5ltFh04YRdilxWEuGn-9TPBv7y7HkDrMHYUVKt2VkEzWcOUgdTEJwTRhMaIRwojPwkYgkVMw4QGPInOx3uRLaYHFNuVNm0-woMWy7npMundCvKraD9D-xpucFp-79IjqeoQ7oYw3xaxgxy5ydJysEM-WD_M1mhxKaAxLnZcunyUOhZIhBQjCAHwepiESMehiGnieZECLnuRExaJY-XLwMdIRJ4HjlMBUjhmKAypFCRgSnj-Y4t0BtinbzZfNcUn8--0NXfp58Fs8z8qapNt2EZwtZ6BuGWdt78e0G9WWVcdpqv5y7UjT7J2w_sl1ipQFPuJQFEoQiglBGynBEcxVoEkSSBEGByzfqyFMelTFmjkawpBH4Yx5B1hiMWUQ6RJBiuPbXdsMMeYck30L8fbW7jQleN8lUFaldOqXmwbXTlYVJNibgaDdLnsEYpu5vySU6BEByShHAXQEDt2UEMSksB6QmLfJzr0wudDscwfaoVVyHbEXzVbuiY_ScUNxCEV8On2ye45EVblQVK4FtGTwN1K2xM-ONDiFtJf8qRbaXJMjMb8sYKJwCTQPPamcmELAVyt6syst05HrWOz89xvqpwsP34OkEtdOgR00CMsPLvy-OzjXML04HHu5cOCYufQs3BcCsBDv35sh64bHLnECeyzoFyi8JGNnCLhkbt2fnwWj0tu7Yz0P9M4Wck1cGEU2Oy_4e1m7j3rRp6oSGd1unhIK-5RrAiFjXUGYcUNjChcZyhNuYTBIGeK4d2-3VJztd5qdwvbPXyPgelhvMqz1Eih4fIUHJ56sOPPMUWCTRkTNJWMHJRt6_k3t-nyiee7DVx9xrMPs1XRNdj_VHXxZ1W26fxi2NYrczw5rE8FzoJqVebN4NYUs1uARAXuTjfuiry9vRhqxrpP9xdDTkdiOIAGKwWsjI9UWTRfpxMzH8y7vzft527WWuPm2YTrKZh1KjPwWWdlLTBMbhmbpkSA1yZH-E5jFHoEXlGCSsUoZoSKPWACA7P9InyDXo64tl9rKkTiUadHMg8rphXnj4iNj5nZI8Gxc3v53WnW6zUZfku_453f5Sm_fwX9ozb3aGhaE3EBzWzMmw8AmWyodA72_lKwGiwwzRlFU5VDkpFsinTGU5RNuhg22VQo4hyslFoYuTdiQhLOOKZYa49sAHMyUrQLaaq7rKAb8Fo-Af7vCcijWfBoOnT2h7L9QfDOIVAYt0FEOP7h1YPYDlF8h9HDO4ySfl-7dx3TGjl3afwmrT-a-r9FU6xPrJwzmdtO4DsfCCsp8A9PigMfEEx3ICnZgaTfL_h7DK09RtyvTRpPyX9Q0jDPThp21H83gLUYabubbqPt-2XTwTR9NF47u4Mqi-nmA5BT606yIeT9-PQhFkYwsOp6iqTEkxrCRmwQw56nW6Ye05DyxNs2Fe-75pXbpNLnbOHvKY-UnyyPrhaI89lThcVp5O4zoJ-K5OLsLv28rIqyXe94H3queuzwx_db_UGdpt9x7MPebeTuM6C7sRf6BJsT91vFVv0TeiNXEnPGFLzRzJpuYPtIiRDaY0QL6JabrgkbRaUE1szTUKck2RAR4i_neV83ux109TkWc3MzUf3cbGX5NwxytyOcPgc-buxpT_bsVEn4KvZuh3x9jgTd2Es7ZUcu_K0erp6r8X0t4HZk1ueAzbHIyd3IQrGbBSwJTztJUO8rJPCPHzRgoOh2qkopT5L11sg6KNoNRlu036JeHixfWd8ZH2taE94HRU_OW65J1X2N1ATV3P6Zw6s2nReZtXDT1sVH8_62rlazW2v9tzI39bwoj38O4ddFOh8OmuJPs91qjp8g98DCiWHPaeR7MqQODA8ubA-ku1XrF18v_g8GkVkz`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for Bytefield syntax', async () => {
        const input = `
[bytefield]
....
(draw-column-headers)
(draw-box "Address" {:span 4})
(draw-box "Size" {:span 2})
(draw-box 0 {:span 2})
(draw-gap "Payload")
(draw-bottom)
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/bytefield/svg/eNrTSClKLNdNzs8pzc3TzUhNTEktKtbk0gCLJuVXKCg5pqQUpRYXKylUWxUXJOYpmNSiSAdnVqXC5YxQ5AwwhdMTCxSUAhIrc_ITU5QQaktK8nM1AW7MLSU`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for Pikchr syntax', async () => {
        const input = `
[pikchr]
....
$r = 0.2in
linerad = 0.75*$r
linewid = 0.25

# Start and end blocks
#
box "element" bold fit
line down 50% from last box.sw
dot rad 250% color black
X0: last.e + (0.3,0)
arrow from last dot to X0
move right 3.9in
box wid 5% ht 25% fill black
X9: last.w - (0.3,0)
arrow from X9 to last box.w


# The main rule that goes straight through from start to finish
#
box "object-definition" italic fit at 11/16 way between X0 and X9
arrow to X9
arrow from X0 to last box.w

# The LABEL: rule
#
arrow right $r from X0 then down 1.25*$r then right $r
oval " LABEL " fit
arrow 50%
oval "\\":\\"" fit
arrow 200%
box "position" italic fit
arrow
line right until even with X9 - ($r,0) \
  then up until even with X9 then to X9
arrow from last oval.e right $r*0.5 then up $r*0.8 right $r*0.8
line up $r*0.45 right $r*0.45 then right
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/pikchr/svg/eNptUk1T2zAQvetX7Jgww0cxisEUZ6aHdoYbNzjkwEW2lVhF0TLyJqL_vispSV3g4NFo3-rt2_c88_ADZFkZJ6xx2qs-3b_XFzOfKsHkSlULcQJPpDyBcj1o_lqL3esoTkSL71BoqzfaUQEt2h5WhtJ76DE4qOUprDxuwKqRuOG9HIPokSAOrCLaoUXPjKp7FUu5SI2lhks4k-XNN3kulPcYJiTxNSEspdjgToM364Hgpmx4kygn6q5PgWsVHytj7YG82ZMHuPqKfNlE2qPOIOLez4OGjTIO_NZqoEERrFGPMJJXaTANHrfrIVOMySVmWRlnxuFgELa_dUdXvY5lMugKMKSs6aJZwJTz-fX8DoL6A62moLXj7ZLZy2avMC7c_KdWflSbxT7-_PXwuEhyeXx-kC2a-X8vBx6R8plzvpx4rhz6BO6UhSJz8RkjzUwc2B58KRYvxRSqJGNp3TccP22Zm_KPkcdsHRkLesdzg6Eh2s-xzDynApD1bN--6krQJz-SE1FaqY97XMiyPjKl6_0Uu89yDthtPQVv64knfwGrmf6K`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('generates the correct Kroki URL for Diagrams.net syntax', async () => {
        const input = `
[diagramsnet]
....
<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="Electron" modified="2022-09-13T07:43:35.176Z" agent="5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) draw.io/20.2.8 Chrome/102.0.5005.167 Electron/19.0.15 Safari/537.36" etag="LhBTAD99BNPTPnW6KKtz" version="20.2.8" type="device">
  <diagram id="ZahvhYCcWguJS4UQkUxV" name="Page-1">
    <mxGraphModel dx="1104" dy="725" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="elJO9X42axDvzzEHx44D-1" value="" style="shape=step;perimeter=stepPerimeter;whiteSpace=wrap;html=1;fixedSize=1;" parent="1" vertex="1">
          <mxGeometry x="340" y="160" width="140" height="30" as="geometry" />
        </mxCell>
        <mxCell id="elJO9X42axDvzzEHx44D-4" value="" style="shape=step;perimeter=stepPerimeter;whiteSpace=wrap;html=1;fixedSize=1;rotation=-180;" parent="1" vertex="1">
          <mxGeometry x="320" y="200" width="140" height="30" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/diagramsnet/svg/eNq1VE1zmzAQvedXaHRKZmqQAGM7mGTy0SYTJ6k7duo2NxXWoIlAjKzY2L--Czj1dKY9tNOe2NVqP957K8bndaHIGsxK6jKm3GGUQJnoVJZZTJ_mH3pDen52NC7qpVRAcr2yMX2vILFGl5QUeHEpIY2pxzyvx0Y97s_Z4DTwT_2-wwfhMyUigxKT-g4jxwtZpnqzIo9zwpnDIoIHYRCROgxOyEVVKVjAt4m0bt8fOH5Ijie384f7d0TJFyA3kLzoE5IasXGkdj3meM6QXOVGF-By5jnM6TOGbcMBeRvR5SM85n0yE0th5L4uYrQC8d3nl_OL69Ho8nE6n5aLcDKxO3pgo-tAid1WENMU1jIBenZEyDiVIjOiIBKRP4t8nX-9ShbZ690sePr08lR_pqQUBeZMEXyPtzmYVdQ3RlT5g05BkbRGujkLKEm3MR14fUoy09TjnTGTOyzAUY_sVaawagNWa2Vl1TmJLktE2drCGOS1NZdadVUqbP7DmCVCHbyFTG0e06E36PxbkFneVOLhCFUVTRA7r3KBcjVmhwAxGK3tm9NCugKlWh7wvvvrSNvUtFvw-0ug7j6OvgSeqK_Xu9372zoIrpE6shbqFQfHYey2QYAzoRorC1VUgZEFWDCtO33zok0uLcwqkUC8QcKj3BYq5tFS1tDRyqPDRLwV3EIjBz2M1skFuFrWbAkG_QBnR6V4iN9Nxx9vzvI9dz7aAiXI9kk_I3U7qH-APfhf2I22wjYL3uND9jdMeB0THvsXTIzdw0o1scMTaV-au39q-A9yu5_Q2XelwGNC`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })
      test('inlines a data.url CSV resolved relative to the document file when loaded from disk', async () => {
        const registry = Extensions.create()
        register(registry)
        const html = await convertFile(fixturePath('docs', 'data.adoc'), {
          to_file: false,
          extension_registry: registry,
          safe: 'unsafe',
          attributes: {
            'kroki-server-url': krokiServerUrl,
          },
        })
        const values = fs.readFileSync(
          fixturePath('docs', 'diagrams', 'data', 'seattle-weather.csv'),
          'utf8',
        )
        const diagramText = JSON.stringify({
          data: {
            values,
            format: {
              type: 'csv',
            },
          },
          mark: 'tick',
          encoding: {
            x: { field: 'precipitation', type: 'quantitative' },
          },
        })
        assertContains(
          html,
          `${krokiServerUrl}/vegalite/svg/${encodeText(diagramText)}`,
        )
      })
      test('generates the correct Kroki URL for WireViz syntax', async () => {
        const input = `
[wireviz]
....
connectors:
  X1:
    type: D-Sub
    subtype: female
    pinlabels: [DCD, RX, TX, DTR, GND, DSR, RTS, CTS, RI]
  X2:
    type: Molex KK 254
    subtype: female
    pinlabels: [GND, RX, TX]

cables:
  W1:
    gauge: 0.25 mm2
    length: 0.2
    color_code: DIN
    wirecount: 3
    shield: true

connections:
  -
    - X1: [5,2,3]
    - W1: [1,2,3]
    - X2: [1,3,2]
  -
    - X1: 5
    - W1: s
....
`
        const registry = Extensions.create()
        register(registry)
        const html = await convert(input, {
          extension_registry: registry,
          attributes: { 'kroki-server-url': krokiServerUrl },
        })
        assertContains(
          html,
          `${krokiServerUrl}/wireviz/svg/eNqNkMGKwjAQhu99inmAdNF0e8nVgIish7agIGVp41gLaSJtgu7bbzL1UDx5yJD5yJ__n1HWGFTOjpNIAE7rWAHc3x0FyLT0LfWTb2d0xaHRSOzeG920qCcBZ7mRDIoTgyocWRUMtodAZBluRVUy2MRS7OrowZceP1bjE_Z74Pn3R1b08WxVJ4lqWo0U_fiK3jW-C-rVF89hGDgxjaZzN4LUK6vt-KvsJQ65OxB79CMq640TkM1Bbj3qiwA3egxG8556a8gtpSdpXBicc8ZZVr_IMZL1koSBI8kYr9-U-UIz_QMAMGVl`,
        )
        assertContains(html, '<div class="imageblock kroki">')
      })

      describe('Diagram options', () => {
        test('sends diagram options as query parameters when using allow-uri-read', async () => {
          const input = `
plantuml::test/fixtures/alice.puml[svg,opts=inline,theme=bluegray]
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            safe: 'safe',
            extension_registry: registry,
            attributes: {
              'allow-uri-read': '',
              'kroki-server-url': krokiServerUrl,
            },
          })
          const svg = fs.readFileSync(
            ospath.join(
              __dirname,
              '..',
              'fixtures',
              'expected',
              'alice-bluegray.svg',
            ),
            'utf8',
          )
          assert.strictEqual(
            html,
            `<div class="imageblock kroki">
<div class="content">
${svg}
</div>
</div>`,
          )
        })
        test('sends diagram options as query parameters when using kroki-fetch-diagram', async () => {
          const input = `
plantuml::test/fixtures/alice.puml[svg,opts=inline,theme=bluegray]
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            safe: 'safe',
            extension_registry: registry,
            attributes: {
              'kroki-fetch-diagram': '',
              imagesdir: '.asciidoctor/kroki',
              'kroki-server-url': krokiServerUrl,
            },
          })
          const svg = fs.readFileSync(
            ospath.join(
              __dirname,
              '..',
              'fixtures',
              'expected',
              'alice-bluegray.svg',
            ),
            'utf8',
          )
          assert.strictEqual(
            html,
            `<div class="imageblock kroki">
<div class="content">
${svg}
</div>
</div>`,
          )
        })
        test('sends diagram options as query parameters with a POST request when using kroki-fetch-diagram', async () => {
          const input = `
plantuml::test/fixtures/alice.puml[svg,opts=inline,theme=bluegray]
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            safe: 'safe',
            extension_registry: registry,
            attributes: {
              'kroki-fetch-diagram': '',
              'kroki-http-method': 'post',
              // the diagram fetched with GET by the previous test must not be reused
              'kroki-cache': 'false',
              imagesdir: '.asciidoctor/kroki',
              'kroki-server-url': krokiServerUrl,
            },
          })
          const svg = fs.readFileSync(
            ospath.join(
              __dirname,
              '..',
              'fixtures',
              'expected',
              'alice-bluegray.svg',
            ),
            'utf8',
          )
          assert.strictEqual(
            html,
            `<div class="imageblock kroki">
<div class="content">
${svg}
</div>
</div>`,
          )
        })
        test('resolves the inline option to a data URI when allow-uri-read is not set', async () => {
          const registry = Extensions.create()
          register(registry)
          const doc = await load(
            'plantuml::test/fixtures/alice.puml[svg,opts=inline]',
            {
              safe: 'safe',
              extension_registry: registry,
              attributes: { 'kroki-server-url': krokiServerUrl },
            },
          )
          const image = doc.findBy({ context: 'image' })[0]
          assert.ok(image, 'expected an image block')
          // The converter has no way to read the diagram itself, so the diagram
          // is embedded as a data-URI image target it can inline directly.
          assert.match(
            image.getAttribute('target'),
            /^data:image\/svg\+xml;base64,/,
          )
        })
        test('keeps the server URL target for the inline option when allow-uri-read is set', async () => {
          const registry = Extensions.create()
          register(registry)
          const doc = await load(
            'plantuml::test/fixtures/alice.puml[svg,opts=inline]',
            {
              safe: 'safe',
              extension_registry: registry,
              attributes: {
                'allow-uri-read': '',
                'kroki-server-url': krokiServerUrl,
              },
            },
          )
          const image = doc.findBy({ context: 'image' })[0]
          assert.ok(image, 'expected an image block')
          // With allow-uri-read the converter fetches the URL itself, so we keep
          // the server URL rather than embedding the content.
          assert.ok(image.getAttribute('target').startsWith(krokiServerUrl))
        })
        test('actually inlines the SVG for the inline option when allow-uri-read is not set', async () => {
          // Regression test for the full HTML conversion, not just the resolved image
          // target: Asciidoctor core only started decoding a data: URI target directly
          // (rather than trying to read it as a remote resource, which requires
          // allow-uri-read) in @asciidoctor/core 4.0.2
          // (https://github.com/asciidoctor/asciidoctor/issues/3791); the equivalent Ruby
          // core fix is merged but not yet in a released gem.
          const input = `
plantuml::test/fixtures/alice.puml[svg,opts=inline]
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            safe: 'safe',
            extension_registry: registry,
            attributes: { 'kroki-server-url': krokiServerUrl },
          })
          assert.match(html, /<svg[\s>]/)
          assert.doesNotMatch(html, /<span class="alt">/)
        })
      })

      describe('Default options', () => {
        const defaultOptionsFixtures = [
          {
            format: 'svg',
            formatLocation: 'default',
            pageAttr: '',
            blockAttr: '',
          },
          {
            format: 'svg',
            formatLocation: 'page attribute (equals default)',
            pageAttr: ':kroki-default-format: svg',
            blockAttr: '',
          },
          {
            format: 'svg',
            formatLocation:
              'page attribute overriding previous png page attribute',
            pageAttr: `:kroki-default-format: png
:kroki-default-format!:`,
            blockAttr: '',
          },
          {
            format: 'svg',
            formatLocation: 'block attribute overriding png page attribute',
            pageAttr: ':kroki-default-format: png',
            blockAttr: ',Diagram,svg',
          },
          {
            format: 'png',
            formatLocation: 'block attribute',
            pageAttr: '',
            blockAttr: ',Diagram,png',
          },
          {
            format: 'png',
            formatLocation: 'page attribute',
            pageAttr: ':kroki-default-format: png',
            blockAttr: '',
          },
          {
            format: 'svg',
            formatLocation: 'default, block attr overrides default inline',
            pageAttr: ':kroki-default-options: inline',
            blockAttr: ',Diagram,opts=none',
          },
          {
            format: 'svg',
            formatLocation: 'default, block attr overrides default interactive',
            pageAttr: ':kroki-default-options: interactive',
            blockAttr: ',Diagram,opts=none',
          },
          {
            format: 'svg',
            formatLocation: 'default, default interactive unset',
            pageAttr: `:kroki-default-options: interactive
:kroki-default-options!:`,
            blockAttr: '',
          },
        ]
        for (const {
          format,
          formatLocation,
          pageAttr,
          blockAttr,
        } of defaultOptionsFixtures) {
          test(`applies ${format}, ${formatLocation}`, async () => {
            const input = `${pageAttr}

[plantuml${blockAttr}]
....
[A] B [C]
paragraph
....`
            const defaultLogger = LoggerManager.getLogger()
            const memoryLogger = MemoryLogger.create()
            try {
              LoggerManager.setLogger(memoryLogger)
              const registry = Extensions.create()
              register(registry)
              const krokiBaseUrl = `http://${container.getHost()}:${container.getMappedPort(8000)}`
              const html = await convert(input, {
                safe: 'safe',
                extension_registry: registry,
                attributes: {
                  'allow-uri-read': true,
                  'kroki-server-url': krokiBaseUrl,
                },
              })
              assertContains(
                html,
                `<img src="${krokiBaseUrl}/plantuml/${format}/eNqLdoxVcFKIdo7lKkgsSkwvSizIAAA36QY3" alt="Diagram">`,
              )
              assert.strictEqual(memoryLogger.getMessages().length, 0)
            } finally {
              LoggerManager.setLogger(defaultLogger)
            }
          })
        }
        test('redirects png to svg when kroki-default-format is png and the diagram type only supports svg', async () => {
          const input = `
[nomnoml]
....
[Pirate|eyeCount: Int|raid();pillage()|
  [beard]--[parrot]
  [beard]-:>[foul mouth]
]
....
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            extension_registry: registry,
            attributes: { 'kroki-default-format': 'png' },
          })
          assertContains(html, 'https://kroki.io/nomnoml/svg/')
        })
        for (const diagramType of [
          'bpmn',
          'bytefield',
          'd2',
          'dbml',
          'excalidraw',
          'goat',
          'lini',
          'pikchr',
          'svgbob',
          'wavedrom',
        ]) {
          test(`redirects png to svg for ${diagramType} when kroki-default-format is png`, async () => {
            const input = `
[${diagramType}]
....
content
....
`
            const registry = Extensions.create()
            register(registry)
            const html = await convert(input, {
              extension_registry: registry,
              attributes: { 'kroki-default-format': 'png' },
            })
            assertContains(html, `https://kroki.io/${diagramType}/svg/`)
          })
        }
        test('keeps png for symbolator, which supports it, when kroki-default-format is png', async () => {
          const input = `
[symbolator]
....
content
....
`
          const registry = Extensions.create()
          register(registry)
          const html = await convert(input, {
            extension_registry: registry,
            attributes: { 'kroki-default-format': 'png' },
          })
          assertContains(html, 'https://kroki.io/symbolator/png/')
        })
        const emptyAttributeValues = [
          { description: 'empty', value: '' },
          { description: 'blank', value: ' ' },
          { description: 'true', value: true },
        ]
        const plantumlSvgUrl =
          'https://kroki.io/plantuml/svg/eNpLzMlMTlXQtVNIyk-yUshIzcnJBwA9iwZL'
        const convertHello = async (blockAttrs, attributes) => {
          const registry = Extensions.create()
          register(registry)
          return await convert(
            `[${blockAttrs}]\n....\nalice -> bob: hello\n....\n`,
            { extension_registry: registry, attributes, safe: 'safe' },
          )
        }
        for (const { description, value } of emptyAttributeValues) {
          test(`uses svg when kroki-default-format is ${description}`, async () => {
            const html = await convertHello('plantuml', {
              'kroki-default-format': value,
            })
            assertContains(html, plantumlSvgUrl)
          })
          test(`uses the default server when kroki-server-url is ${description}`, async () => {
            const html = await convertHello('plantuml', {
              'kroki-server-url': value,
            })
            assertContains(html, plantumlSvgUrl)
          })
          test(`ignores kroki-plantuml-include-paths when it is ${description}`, async () => {
            const html = await convertHello('plantuml', {
              'kroki-plantuml-include-paths': value,
            })
            assertContains(html, plantumlSvgUrl)
          })
          test(`ignores kroki-plantuml-include when it is ${description}`, async () => {
            const html = await convertHello('plantuml', {
              'kroki-plantuml-include': value,
            })
            assertContains(html, plantumlSvgUrl)
          })
        }
        test('uses svg and keeps a valid role class when the format attribute is blank', async () => {
          const html = await convertHello('plantuml,role=sequence,format=" "')
          assertContains(html, plantumlSvgUrl)
          assertContains(html, 'imageblock sequence kroki-format-svg kroki')
        })
        const inlineOptionsFixtures = [
          {
            location: 'page attr',
            pageAttr: ':kroki-default-options: inline',
            blockAttr: '',
          },
          {
            location: 'block attr',
            pageAttr: '',
            blockAttr: ',opts=inline',
          },
          {
            location: 'block attr overriding page attr',
            pageAttr: ':kroki-default-options: interactive',
            blockAttr: ',opts=inline',
          },
        ]
        for (const { location, pageAttr, blockAttr } of inlineOptionsFixtures) {
          test(`inlines SVG (opts via ${location}) using allow-uri-read`, async () => {
            const input = `
:imagesdir: .asciidoctor/kroki
${pageAttr}

plantuml::test/fixtures/alice.puml[svg,role=sequence${blockAttr}]
`
            const registry = Extensions.create()
            register(registry)
            const html = await convert(input, {
              safe: 'safe',
              extension_registry: registry,
              attributes: {
                'allow-uri-read': true,
                'kroki-server-url': krokiServerUrl,
              },
            })
            const svg = fs.readFileSync(
              ospath.join(__dirname, '..', 'fixtures', 'expected', 'alice.svg'),
              'utf8',
            )
            assert.strictEqual(
              html,
              `<div class="imageblock sequence kroki-format-svg kroki">
<div class="content">
${svg}
</div>
</div>`,
            )
          })
          test(`inlines SVG (opts via ${location}) using kroki-fetch-diagram`, async () => {
            const input = `
:imagesdir: .asciidoctor/kroki
${pageAttr}

bytefield::test/fixtures/simple.bytefield[svg,role=bytefield${blockAttr}]
`
            const registry = Extensions.create()
            register(registry)
            const html = await convert(input, {
              safe: 'safe',
              extension_registry: registry,
              attributes: {
                'kroki-fetch-diagram': true,
                'kroki-server-url': krokiServerUrl,
              },
            })
            const svg = fs.readFileSync(
              ospath.join(
                __dirname,
                '..',
                'fixtures',
                'expected',
                'bytefield.svg',
              ),
              'utf8',
            )
            assertContains(html, svg)
          })
        }

        const interactiveOptionsFixtures = [
          {
            location: 'page attr',
            pageAttr: ':kroki-default-options: interactive',
            blockAttr: '',
          },
          {
            location: 'block attr',
            pageAttr: '',
            blockAttr: ',opts=interactive',
          },
          {
            location: 'block attr overriding page attr',
            pageAttr: ':kroki-default-options: inline',
            blockAttr: ',opts=interactive',
          },
        ]
        for (const {
          location,
          pageAttr,
          blockAttr,
        } of interactiveOptionsFixtures) {
          test(`renders SVG as interactive object (opts via ${location}) using allow-uri-read`, async () => {
            const input = `
:imagesdir: .asciidoctor/kroki
${pageAttr}

vegalite::test/fixtures/chart.vlite[svg,role=chart${blockAttr}]
`
            const registry = Extensions.create()
            register(registry)
            const html = await convert(input, {
              safe: 'safe',
              extension_registry: registry,
              attributes: {
                'data-uri': true,
                'allow-uri-read': true,
                'kroki-server-url': krokiServerUrl,
              },
            })
            assertContains(
              html,
              '<object type="image/svg+xml" data="data:image/svg+xml;base64,PHN2Zy',
            )
          })
          test(`renders SVG as interactive object (opts via ${location}) using kroki-fetch-diagram`, async () => {
            const input = `
:imagesdir: .asciidoctor/kroki
${pageAttr}

plantuml::test/fixtures/alice.puml[svg,role=sequence${blockAttr}]
`
            const registry = Extensions.create()
            register(registry)
            const html = await convert(input, {
              safe: 'safe',
              extension_registry: registry,
              attributes: {
                'kroki-fetch-diagram': true,
                'kroki-server-url': krokiServerUrl,
              },
            })
            const file = fixturePath('alice.puml')
            const hash = createHash('sha256')
              .update(`${krokiServerUrl}/plantuml/svg/${encode(file)}`)
              .digest('hex')
            assertContains(
              html,
              `<object type="image/svg+xml" data=".asciidoctor/kroki/diag-${hash}.svg"><span class="alt">Diagram</span></object>`,
            )
          })
        }
      })
    }
  })
})

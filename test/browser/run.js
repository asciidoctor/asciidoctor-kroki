/* eslint-env node, es6 */
const path = require('node:path')
const puppeteer = require('puppeteer')
const { startKrokiStubServer } = require('./kroki-stub-server.js')

// puppeteer options
const opts = {
  headless: 'new',
  timeout: 10000,
  args: ['--allow-file-access-from-files', '--no-sandbox']
}

const log = async (msg) => {
  const args = []
  for (let i = 0; i < msg.args().length; ++i) {
    args.push(await msg.args()[i].jsonValue())
  }
  const type = msg.type()
  let log
  if (type === 'warning') {
    log = console.warn
  } else {
    log = console[msg.type()]
  }
  if (args.length === 0) {
    log.apply(this, [msg._text])
  } else {
    log.apply(this, args)
  }
  return args
};

(async function () {
  try {
    const krokiStub = await startKrokiStubServer()
    const browser = await puppeteer.launch(opts)
    const page = await browser.newPage()
    page.exposeFunction('mochaOpts', () => ({ reporter: 'spec' }))
    page.exposeFunction('krokiStub', (action) => {
      if (action === 'reset') {
        krokiStub.requests.length = 0
      }
      return { url: krokiStub.url, requests: krokiStub.requests }
    })
    page.on('console', async (msg) => {
      const args = await log(msg)
      if (args[0] && typeof args[0] === 'string') {
        if (args[0] === '%d failures') {
          process.exit(parseInt(args[1]))
        } else if (args[0].startsWith('Unable to start the browser tests suite')) {
          process.exit(1)
        }
      }
    })
    await page.goto('file://' + path.join(__dirname, 'index.html'), { waitUntil: 'networkidle2' })
    browser.close()
    krokiStub.close()
  } catch (err) {
    console.error('Unable to run tests using Puppeteer', err)
    process.exit(1)
  }
})().catch((err) => {
  console.error('Unable to launch Chrome with Puppeteer', err)
  process.exit(1)
})

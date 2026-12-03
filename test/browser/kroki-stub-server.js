/* eslint-env node, es6 */
const { createServer } = require('node:http')

/**
 * Start a server that stands in for a Kroki server on another origin.
 * It answers the CORS preflight requests the way kroki.io does, and records every request it receives.
 *
 * @returns {Promise<{url: string, requests: {method: string, url: string, headers: {}}[], close: function}>}
 */
module.exports.startKrokiStubServer = () => {
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers })
    req.resume()
    req.on('end', () => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST,GET,OPTIONS',
          'Access-Control-Allow-Headers': 'Access-Control-Allow-Origin,Origin,Content-Type,Accept'
        })
        res.end()
        return
      }
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' })
      res.end('alice -> bob (stub)')
    })
  })
  return new Promise((resolve) => {
    server.listen(0, 'localhost', () => {
      resolve({
        url: `http://localhost:${server.address().port}`,
        requests,
        close: () => server.close()
      })
    })
  })
}

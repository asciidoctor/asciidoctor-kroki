const { parentPort } = require('node:worker_threads')
const { createServer } = require('node:http')

const server = createServer(function (req, res) {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(req.headers))
})
server.listen(0, 'localhost', () => {
  parentPort.postMessage({ port: server.address().port })
})

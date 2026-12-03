const { parentPort } = require('node:worker_threads')
const { createServer } = require('node:http')

const server = createServer(function (req, res) {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
  res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xc3, 0xa9]))
})
server.listen(0, 'localhost', () => {
  parentPort.postMessage({ port: server.address().port })
})

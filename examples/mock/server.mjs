/**
 * Mock upstream for the demo. Serves examples/mock/snapshot.json on 8765.
 *
 * Nothing here touches a real service: this is the stand-in you point the
 * plugin at when you want to see the tool, the panel route and the SSE stream
 * work end to end without any private data.
 *
 *   node examples/mock/server.mjs          # http://127.0.0.1:8765/api/snapshot
 *   node examples/mock/server.mjs 9001     # custom port
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const snapshot = JSON.parse(readFileSync(path.join(HERE, 'snapshot.json'), 'utf8'))

const port = Number(process.argv[2] ?? 8765)
const host = '127.0.0.1'

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${host}:${port}`)
  if (req.method === 'GET' && url.pathname === '/api/snapshot') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(snapshot))
    return
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ ok: false, error: 'not_found' }))
})

server.listen(port, host, () => {
  process.stdout.write(`mock upstream on http://${host}:${port}/api/snapshot\n`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}

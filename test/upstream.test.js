import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { getSnapshot, disposeUpstream } from '../src/lib/upstream.js'
import { normalizeConfig } from '../src/lib/config.js'

/** Start a throwaway upstream and return { url, close }. */
async function startUpstream(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    // The shared keep-alive agent can keep a socket open, which makes
    // server.close() wait forever. Drop the connections first, then close.
    close: () =>
      new Promise((resolve) => {
        disposeUpstream()
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

function cfgFor(url, extra = {}) {
  return normalizeConfig({ upstreamUrl: url, snapshotPath: '/api/snapshot', ...extra })
}

test('reads a JSON snapshot and serves the second call from cache', async (t) => {
  disposeUpstream()
  let hits = 0
  const upstream = await startUpstream((req, res) => {
    hits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, value: 42 }))
  })
  t.after(() => upstream.close())

  const cfg = cfgFor(upstream.url)
  const first = await getSnapshot(cfg)
  assert.equal(first.ok, true)
  assert.equal(first.data.value, 42)
  assert.equal(first.source, 'network')

  const second = await getSnapshot(cfg)
  assert.equal(second.ok, true)
  assert.equal(second.source, 'cache')
  assert.equal(hits, 1)

  const forced = await getSnapshot(cfg, { force: true })
  assert.equal(forced.source, 'network')
  assert.equal(hits, 2)
})

test('non-2xx becomes a structured error, not a throw', async (t) => {
  disposeUpstream()
  const upstream = await startUpstream((req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'down' }))
  })
  t.after(() => upstream.close())

  const result = await getSnapshot(cfgFor(upstream.url))
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upstream_http_error')
  assert.equal(result.status, 503)
})

test('invalid JSON is reported as invalid_response', async (t) => {
  disposeUpstream()
  const upstream = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('not json at all')
  })
  t.after(() => upstream.close())

  const result = await getSnapshot(cfgFor(upstream.url))
  assert.equal(result.ok, false)
  assert.equal(result.error, 'invalid_response')
})

test('a closed port becomes upstream_offline', async () => {
  disposeUpstream()
  // Grab a free port, then close it so the connection is refused.
  const probe = await startUpstream((req, res) => res.end('{}'))
  await probe.close()
  const result = await getSnapshot(cfgFor(probe.url), { force: true })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upstream_offline')
})

test('a slow upstream times out with a hint', async (t) => {
  disposeUpstream()
  const upstream = await startUpstream((req, res) => {
    // never answer
    void req
    void res
  })
  t.after(() => upstream.close())

  const result = await getSnapshot(cfgFor(upstream.url, { requestTimeoutMs: 150 }), { force: true })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upstream_timeout')
  assert.ok(result.hint.includes('never restarts'))
})

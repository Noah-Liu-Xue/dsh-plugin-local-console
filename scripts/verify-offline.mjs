#!/usr/bin/env node
/**
 * Offline end-to-end verification: boots the mock upstream in-process, then
 * exercises the same code paths the plugin uses at runtime — snapshot read,
 * panel payload, SSE frame, and the size bound. No DSH host required.
 *
 *   node scripts/verify-offline.mjs
 */
import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../src/lib/config.js'
import { buildPanelPayload } from '../src/lib/panel.js'
import { getSnapshot, disposeUpstream } from '../src/lib/upstream.js'
import { compactSnapshot, formatSseFrame } from '../src/panel/events.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const snapshot = JSON.parse(
  readFileSync(path.join(HERE, '..', 'examples', 'mock', 'snapshot.json'), 'utf8'),
)

const server = http.createServer((req, res) => {
  if (req.url?.split('?')[0] === '/api/snapshot') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(snapshot))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: false, error: 'not_found' }))
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()

const config = normalizeConfig({
  upstreamUrl: `http://127.0.0.1:${port}`,
  snapshotPath: '/api/snapshot',
})

let failed = 0
const check = (label, ok, detail = '') => {
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}\n`)
  if (!ok) failed += 1
}

try {
  const snap = await getSnapshot(config)
  check('snapshot read succeeds', snap.ok === true)
  check('mock payload is the one we served', snap.data?.service?.name === 'demo-local-service')

  const payload = await buildPanelPayload(config)
  check('panel payload online', payload.upstream?.online === true)
  check('panel payload bounded', payload.upstream?.truncated === false)
  check('panel links carry the upstream', payload.links?.upstream === config.upstreamUrl)

  const frame = formatSseFrame('snapshot', compactSnapshot(snap, config))
  check('sse frame is well formed', frame.startsWith('event: snapshot\ndata: {'))

  // Offline path: point at a port nothing listens on and expect a value, not a throw.
  disposeUpstream()
  const deadConfig = normalizeConfig({
    upstreamUrl: `http://127.0.0.1:${port + 1}`,
    snapshotPath: '/api/snapshot',
    requestTimeoutMs: 300,
  })
  const offline = await getSnapshot(deadConfig, { force: true })
  check('offline is reported as a value', offline.ok === false && Boolean(offline.error), offline.error)
  const offlinePayload = await buildPanelPayload(deadConfig)
  check('offline panel still renders', offlinePayload.ok === true && offlinePayload.upstream.online === false)
} finally {
  disposeUpstream()
  await new Promise((resolve) => server.close(resolve))
}

if (failed > 0) {
  process.stdout.write(`\n${failed} check(s) failed\n`)
  process.exit(1)
}
process.stdout.write('\noffline verification passed\n')

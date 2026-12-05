import test from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../src/index.js'
import { EVENTS_PATH, compactSnapshot, formatSseFrame } from '../src/panel/events.js'
import { PANEL_API_PATH } from '../src/panel/route.js'
import { UPSTREAM_PROXY_PREFIX } from '../src/panel/proxy.js'

test('plugin exports the DSH contract', () => {
  assert.equal(plugin.name, 'local-console')
  assert.deepEqual(plugin.inject, ['tools'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(typeof plugin.Config, 'function')
})

test('L1 tool list is read-only and L2 ships nothing by default', () => {
  assert.deepEqual(plugin.L1_TOOL_NAMES, ['local_console_snapshot'])
  assert.deepEqual(plugin.L2_TOOL_NAMES, [])
})

test('all host paths are namespaced and distinct', () => {
  const paths = [PANEL_API_PATH, EVENTS_PATH, UPSTREAM_PROXY_PREFIX]
  for (const p of paths) assert.ok(p.startsWith('/local-console/'), p)
  assert.equal(new Set(paths).size, paths.length)
  // Every route must live under the public namespace only.
  for (const p of paths) assert.ok(p.startsWith('/local-console/'), p)
})

test('SSE frames are well formed for success and failure', () => {
  const ok = formatSseFrame('snapshot', { ok: true })
  assert.equal(ok, 'event: snapshot\ndata: {"ok":true}\n\n')

  const offline = compactSnapshot(
    { ok: false, error: 'upstream_offline', hint: 'not running' },
    { eventsMaxBytes: 4096 },
  )
  assert.equal(offline.ok, false)
  assert.equal(offline.error, 'upstream_offline')
  assert.equal(offline.hint, 'not running')

  const online = compactSnapshot(
    { ok: true, data: { a: 1 }, fetchedAt: '2026-01-01T00:00:00.000Z', source: 'cache' },
    { eventsMaxBytes: 4096 },
  )
  assert.equal(online.ok, true)
  assert.equal(online.source, 'cache')
  assert.deepEqual(online.data, { a: 1 })
})

test('oversized snapshots are bounded before they reach SSE', () => {
  const big = { rows: Array.from({ length: 400 }, (_, i) => ({ i, pad: 'y'.repeat(60) })) }
  const compact = compactSnapshot(
    { ok: true, data: big, fetchedAt: '2026-01-01T00:00:00.000Z', source: 'network' },
    { eventsMaxBytes: 512 },
  )
  assert.equal(compact.truncated, true)
  assert.equal(compact.data, null)
  assert.ok(compact.preview.length > 0)
})

test('apply registers without a web server or skills service', () => {
  const disposers = []
  const ctx = {
    tools: { register: (def) => (disposers.push(def.name), () => {}) },
    on() {},
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    inject() {
      return () => {}
    },
  }
  assert.doesNotThrow(() => plugin.apply(ctx, { upstreamUrl: 'http://127.0.0.1:8765' }))
  assert.ok(disposers.includes('local_console_snapshot'))
})

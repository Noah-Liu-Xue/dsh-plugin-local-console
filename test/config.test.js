import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig, defaultConfig, Config } from '../src/lib/config.js'

test('defaults point at loopback and a site path', () => {
  const cfg = defaultConfig()
  assert.match(cfg.upstreamUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(cfg.snapshotPath.startsWith('/'))
  assert.equal(cfg.allowRemoteUpstream, false)
})

test('accepts a loopback upstream with custom path', () => {
  const cfg = normalizeConfig({ upstreamUrl: 'http://127.0.0.1:9001', snapshotPath: '/v1/state' })
  assert.equal(cfg.upstreamUrl, 'http://127.0.0.1:9001')
  assert.equal(cfg.snapshotPath, '/v1/state')
})

test('rejects a remote upstream unless explicitly allowed', () => {
  assert.throws(
    () => normalizeConfig({ upstreamUrl: 'http://10.0.0.5:8765' }),
    /only loopback upstreams/,
  )
  const cfg = normalizeConfig({ upstreamUrl: 'http://10.0.0.5:8765', allowRemoteUpstream: true })
  assert.equal(cfg.allowRemoteUpstream, true)
})

test('rejects a non-http scheme and a relative snapshot path', () => {
  assert.throws(() => normalizeConfig({ upstreamUrl: 'file:///tmp/x' }), /http\(s\)/)
  assert.throws(() => normalizeConfig({ snapshotPath: 'api/snapshot' }), /site-absolute/)
})

test('rejects a pluginDataDir outside the package', () => {
  // os.tmpdir() is absolute on every platform. A Windows literal is not
  // absolute on Linux, so that case would fail for the wrong reason there.
  const outside = path.resolve(os.tmpdir(), 'local-console-outside')
  assert.throws(
    () => normalizeConfig({ pluginDataDir: outside }),
    /must stay inside the plugin package/,
  )
})

test('clamps integer options', () => {
  assert.throws(() => normalizeConfig({ requestTimeoutMs: 10 }), /integer in \[100, 30000\]/)
  const cfg = normalizeConfig({ requestTimeoutMs: 4000, panelRefreshMs: 6000 })
  assert.equal(cfg.requestTimeoutMs, 4000)
  assert.equal(cfg.panelRefreshMs, 6000)
})

test('Standard Schema facade reports issues instead of throwing', () => {
  const result = Config['~standard'].validate({ upstreamUrl: 'nope' })
  assert.ok(Array.isArray(result.issues))
  assert.ok(result.issues.length > 0)
})

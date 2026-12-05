import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveUpstreamPath, UPSTREAM_PROXY_PREFIX } from '../src/panel/proxy.js'

test('resolves a plain prefixed path', () => {
  assert.equal(
    resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/state`),
    '/api/state',
  )
})

test('rejects the bare prefix and anything outside it', () => {
  assert.equal(resolveUpstreamPath(UPSTREAM_PROXY_PREFIX), null)
  assert.equal(resolveUpstreamPath('/other-prefix/upstream/api/x'), null)
  assert.equal(resolveUpstreamPath('/other/api/x'), null)
})

test('rejects traversal, encoded traversal, backslash, NUL and double slash', () => {
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/../secret`), null)
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/%2e%2e/secret`), null)
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api\\..\\secret`), null)
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/a//b`), null)
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/%00`), null)
})

test('rejects malformed percent-encoding', () => {
  assert.equal(resolveUpstreamPath(`${UPSTREAM_PROXY_PREFIX}/api/%ZZ`), null)
})

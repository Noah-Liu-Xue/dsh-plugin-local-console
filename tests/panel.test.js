import test from 'node:test'
import assert from 'node:assert/strict'
import { boundPayload } from '../src/lib/panel.js'

test('small payload passes through unchanged', () => {
  const data = { a: 1, b: [1, 2, 3] }
  const bounded = boundPayload(data, 4096)
  assert.equal(bounded.truncated, false)
  assert.deepEqual(bounded.data, data)
  assert.ok(bounded.bytes > 0)
})

test('oversized payload is bounded, not forwarded', () => {
  const data = { rows: Array.from({ length: 500 }, (_, i) => ({ i, pad: 'x'.repeat(50) })) }
  const bounded = boundPayload(data, 1024)
  assert.equal(bounded.truncated, true)
  assert.equal(bounded.reason, 'over_limit')
  assert.equal(bounded.data, null)
  assert.ok(bounded.bytes > 1024)
  assert.equal(bounded.limit_bytes, 1024)
  assert.deepEqual(bounded.keys, ['rows'])
  assert.ok(bounded.preview.length > 0)
})

test('unserializable payload degrades instead of throwing', () => {
  const circular = {}
  circular.self = circular
  const bounded = boundPayload(circular, 4096)
  assert.equal(bounded.truncated, true)
  assert.equal(bounded.reason, 'unserializable')
  assert.equal(bounded.data, null)
})

/**
 * Host-side builder for the DSH panel payload.
 *
 * One same-origin GET returns everything the panel renders. The upstream
 * service stays the source of truth: this module reads one snapshot and
 * bounds it. It never starts, stops or writes the target, and it never
 * forwards an unbounded body to the client.
 */
import { getSnapshot } from './upstream.js'

const STALE_HINT =
  'upstream is not reachable; this plugin will not start it. Run your service and reload.'

/**
 * Bound an arbitrary JSON value by serialized size.
 *
 * A panel that quietly ships a 20 MB payload is worse than one that says
 * "truncated". Keep the shape inspectable: keys + a preview slice.
 *
 * @param {unknown} data
 * @param {number} maxBytes
 */
export function boundPayload(data, maxBytes) {
  let text
  try {
    text = JSON.stringify(data)
  } catch {
    return { truncated: true, reason: 'unserializable', bytes: null, keys: [], preview: null, data: null }
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes <= maxBytes) return { truncated: false, bytes, keys: null, preview: null, data }
  const topKeys = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : []
  return {
    truncated: true,
    reason: 'over_limit',
    bytes,
    limit_bytes: maxBytes,
    keys: topKeys.slice(0, 40),
    preview: text.slice(0, 2000),
    data: null,
  }
}

/**
 * Build one bounded, read-only panel payload.
 *
 * Resolves `{ ok, fetched_at, refresh_ms, links, upstream }`.
 * `upstream.online === false` carries the structured offline error and hint.
 */
export async function buildPanelPayload(config) {
  const fetchedAt = new Date().toISOString()
  const snapshot = await getSnapshot(config)

  const payload = {
    ok: true,
    fetched_at: snapshot.ok ? snapshot.fetchedAt : fetchedAt,
    refresh_ms: config.panelRefreshMs,
    links: {
      upstream: config.upstreamUrl,
      snapshot_path: config.snapshotPath,
    },
    upstream: { online: false },
  }

  if (!snapshot.ok) {
    payload.upstream = {
      online: false,
      error: snapshot.error,
      hint: snapshot.hint ?? STALE_HINT,
      status: snapshot.status ?? null,
    }
    return payload
  }

  const bounded = boundPayload(snapshot.data, config.payloadMaxBytes)
  payload.upstream = {
    online: true,
    source: snapshot.source ?? 'network',
    ...bounded,
  }
  return payload
}

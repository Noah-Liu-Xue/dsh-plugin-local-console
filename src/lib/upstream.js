/**
 * Shared, single-flight upstream snapshot source.
 *
 * The design rule that matters for reuse: the target service stays the only
 * source of truth. This module reads one JSON snapshot over HTTP and never
 * starts, restarts, or writes the target — if it is down, we report it as
 * down. A short TTL plus in-flight joining removes duplicate reads when the
 * panel, the SSE stream and a tool all ask at once.
 *
 * Dependency-free on purpose: node:http only, no client libraries.
 */
import http from 'node:http'
import { classifyNetworkError, offlineResult } from './errors.js'

/** Hard cap on an upstream response body. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEFAULT_SNAPSHOT_TTL_MS = 1500

/** Keep-alive agent so repeated polling reuses one socket. */
export const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 2 })

/** key -> { expiresAt, fetchedAt, data, bodyText } */
const cache = new Map()
/** key -> Promise (in-flight request, joined by concurrent callers) */
const inflight = new Map()

function cacheKey(config) {
  return `${config.upstreamUrl}${config.snapshotPath}`
}

/** Drop every cached entry and destroy sockets (plugin teardown). */
export function disposeUpstream() {
  cache.clear()
  inflight.clear()
  upstreamAgent.destroy()
}

/** Diagnostics for tests/operator tooling. */
export function snapshotCacheStats() {
  return { entries: cache.size, inflight: inflight.size }
}

/** Synchronous view of the freshest cached snapshot (status line use). */
export function peekSnapshot(config) {
  const cached = cache.get(cacheKey(config))
  if (!cached) return null
  return { data: cached.data, fetchedAt: cached.fetchedAt, expiresAt: cached.expiresAt }
}

function endpointOf(config) {
  const url = new URL(config.snapshotPath, config.upstreamUrl)
  return { host: url.hostname, port: url.port || 80, path: url.pathname + url.search }
}

function fetchSnapshot(config) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const endpoint = endpointOf(config)
    let request
    try {
      request = http.request(
        {
          host: endpoint.host,
          port: endpoint.port,
          path: endpoint.path,
          method: 'GET',
          agent: upstreamAgent,
          headers: { accept: 'application/json' },
        },
        (response) => {
          const chunks = []
          let total = 0
          response.on('data', (chunk) => {
            total += chunk.length
            if (total > MAX_RESPONSE_BYTES) {
              request.destroy(new Error('upstream response exceeded size limit'))
              return
            }
            chunks.push(chunk)
          })
          response.on('end', () => {
            const status = response.statusCode ?? 0
            const text = Buffer.concat(chunks).toString('utf8')
            if (status < 200 || status >= 300) {
              finish({
                ok: false,
                fetched_at: new Date().toISOString(),
                error: 'upstream_http_error',
                status,
                hint: 'upstream returned a non-2xx status; this plugin never restarts it',
              })
              return
            }
            try {
              const data = JSON.parse(text)
              finish({ ok: true, data, bodyText: JSON.stringify(data) })
            } catch {
              finish({
                ok: false,
                fetched_at: new Date().toISOString(),
                error: 'invalid_response',
                hint: 'upstream did not return valid JSON',
                status,
              })
            }
          })
          response.on('error', (error) => finish(offlineResult(classifyNetworkError(error))))
        },
      )
    } catch (error) {
      finish(offlineResult(classifyNetworkError(error)))
      return
    }

    request.setTimeout(config.requestTimeoutMs, () => {
      const error = new Error(`upstream request timed out after ${config.requestTimeoutMs} ms`)
      error.code = 'LOCAL_CONSOLE_TIMEOUT'
      request.destroy(error)
    })
    request.on('error', (error) => finish(offlineResult(classifyNetworkError(error))))
    request.end()
  })
}

/**
 * Read the configured snapshot path through the shared cache.
 *
 * Concurrent callers share one in-flight request; a result younger than
 * `ttlMs` is served from cache. `force` bypasses the cache (explicit refresh).
 *
 * @returns {Promise<
 *   | { ok: true, data: object, fetchedAt: string, bodyText: string, source: 'cache' | 'network' }
 *   | { ok: false, fetched_at: string, error: string, hint?: string, status?: number }
 * >}
 */
export function getSnapshot(config, { ttlMs = DEFAULT_SNAPSHOT_TTL_MS, force = false } = {}) {
  const key = cacheKey(config)
  const now = Date.now()

  if (!force) {
    const cached = cache.get(key)
    if (cached && cached.expiresAt > now) {
      return Promise.resolve({
        ok: true,
        data: cached.data,
        fetchedAt: cached.fetchedAt,
        bodyText: cached.bodyText,
        source: 'cache',
      })
    }
    const active = inflight.get(key)
    if (active) return active
  }

  const pending = fetchSnapshot(config)
    .then((result) => {
      if (result.ok) {
        const fetchedAt = new Date().toISOString()
        cache.set(key, {
          expiresAt: Date.now() + Math.max(100, ttlMs),
          fetchedAt,
          data: result.data,
          bodyText: result.bodyText,
        })
        return { ...result, fetchedAt, source: 'network' }
      }
      return result
    })
    .finally(() => {
      inflight.delete(key)
    })

  inflight.set(key, pending)
  return pending
}

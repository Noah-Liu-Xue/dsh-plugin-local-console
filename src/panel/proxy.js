/**
 * Same-origin reverse proxy to the local service.
 *
 * Why this exists: an embedded page that calls the service directly hits CORS,
 * Private Network Access and third-party-cookie policies inside Electron and
 * webviews. Routing through the Host makes every call same-origin.
 *
 * Security posture (deliberate):
 * - only the configured loopback upstream (enforced again in bin/config);
 * - prefix-bounded path only, no `..`, `\`, `//` or NUL after decoding;
 * - GET/POST only, 2 MB request cap, 16 MB response cap, hard timeout;
 * - forwards only `accept` / `content-type`, never Host cookies or auth.
 */
import http from 'node:http'
import { appendAudit, hashArgs } from '../lib/audit.js'
import { upstreamAgent, getSnapshot } from '../lib/upstream.js'
import { rejectUnsafeRequest } from './route.js'

export const UPSTREAM_PROXY_PREFIX = '/local-console/upstream'
const MAX_REQUEST_BODY = 2 * 1024 * 1024
const MAX_RESPONSE_BODY = 16 * 1024 * 1024

function sendJson(response, status, body) {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(text)
}

async function readRequestBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_REQUEST_BODY) {
      const error = new Error('request body too large')
      error.code = 'BODY_TOO_LARGE'
      throw error
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function upstreamEndpoint(config) {
  const url = new URL(config.upstreamUrl)
  return { host: url.hostname, port: url.port || 80 }
}

/** Forward one request to the configured upstream origin. */
export function forwardToUpstream(config, { method, path, body, timeoutMs }) {
  return new Promise((resolve) => {
    const headers = { accept: 'application/json' }
    if (body && body.length > 0) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(body.length)
    }
    const endpoint = upstreamEndpoint(config)
    const request = http.request(
      {
        host: endpoint.host,
        port: endpoint.port,
        path,
        method,
        headers,
        agent: upstreamAgent,
      },
      (response) => {
        const chunks = []
        let total = 0
        response.on('data', (chunk) => {
          total += chunk.length
          if (total > MAX_RESPONSE_BODY) {
            request.destroy(new Error('upstream response too large'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          resolve({
            ok: true,
            status: response.statusCode ?? 502,
            contentType: response.headers['content-type'] ?? 'application/json; charset=utf-8',
            body: Buffer.concat(chunks),
          })
        })
        response.on('error', (error) => resolve({ ok: false, status: 502, error }))
      },
    )
    request.setTimeout(timeoutMs, () => {
      const error = new Error(`upstream proxy timed out after ${timeoutMs} ms`)
      error.code = 'ETIMEDOUT'
      request.destroy(error)
    })
    request.on('error', (error) => resolve({ ok: false, status: 502, error }))
    if (body && body.length > 0) request.write(body)
    request.end()
  })
}

/**
 * Resolve a proxy request path to the upstream path.
 * Returns null when the path escapes the prefix or is not a safe site path.
 */
export function resolveUpstreamPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith(`${UPSTREAM_PROXY_PREFIX}/`)) {
    return null
  }
  const target = pathname.slice(UPSTREAM_PROXY_PREFIX.length)
  if (!target.startsWith('/')) return null
  let decoded
  try {
    decoded = decodeURIComponent(target)
  } catch {
    return null
  }
  if (decoded.includes('\u0000') || decoded.includes('\\') || decoded.includes('//')) return null
  if (decoded.split('/').some((segment) => segment === '..' || segment === '.')) return null
  return target
}

/** Register the same-origin proxy while the Host web server exists. */
export function registerUpstreamProxy(ctx, config) {
  if (typeof ctx.inject !== 'function') return () => {}
  return ctx.inject(['webServer'], (scope) => {
    const server = scope.webServer
    if (!server || typeof server.register !== 'function') return () => {}

    const handler = async (req, res) => {
      const denied = rejectUnsafeRequest(ctx, req)
      if (denied !== null) return sendJson(res, denied, { ok: false, error: 'forbidden' })
      const method = String(req.method ?? 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
      }
      let parsed
      try {
        parsed = new URL(String(req.url ?? '/'), 'http://127.0.0.1')
      } catch {
        return sendJson(res, 400, { ok: false, error: 'bad_request' })
      }
      const targetPath = resolveUpstreamPath(parsed.pathname)
      if (!targetPath) return sendJson(res, 404, { ok: false, error: 'not_found' })

      // Serve the snapshot path from the shared cache so the proxied page, the
      // panel summary and the agent tools share one upstream read per TTL.
      if (method === 'GET' && targetPath.split('?')[0] === config.snapshotPath) {
        const snapshot = await getSnapshot(config)
        if (!snapshot.ok) {
          return sendJson(res, 502, {
            ok: false,
            error: snapshot.error ?? 'upstream_unreachable',
            hint: `cannot reach ${config.upstreamUrl}; this plugin never starts it`,
          })
        }
        res.statusCode = 200
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.setHeader('content-length', String(Buffer.byteLength(snapshot.bodyText, 'utf8')))
        res.end(snapshot.bodyText)
        return
      }

      let body = null
      if (method === 'POST') {
        try {
          body = await readRequestBody(req)
        } catch (error) {
          if (error?.code === 'BODY_TOO_LARGE') {
            return sendJson(res, 413, { ok: false, error: 'body_too_large' })
          }
          return sendJson(res, 400, { ok: false, error: 'bad_body' })
        }
      }

      const startedAt = Date.now()
      const upstream = await forwardToUpstream(config, {
        method,
        path: targetPath + (parsed.search || ''),
        body,
        timeoutMs: Math.max(config.requestTimeoutMs * 3, 15_000),
      })

      const auditWrite = (ok, status) => {
        if (method !== 'POST') return
        const bytes = body ? Buffer.byteLength(body) : 0
        void appendAudit(config, {
          ts: new Date().toISOString(),
          tool: 'proxy_write',
          source: 'panel',
          path: targetPath.split('?')[0],
          args_hash: hashArgs({ path: targetPath.split('?')[0], bytes }),
          ok,
          status,
          duration_ms: Date.now() - startedAt,
          bytes,
        })
      }

      if (!upstream.ok) {
        auditWrite(false, upstream.status)
        return sendJson(res, upstream.status, {
          ok: false,
          error: 'upstream_unreachable',
          hint: `cannot reach ${config.upstreamUrl}; this plugin never starts it`,
        })
      }
      auditWrite(upstream.status < 400, upstream.status)
      res.statusCode = upstream.status
      res.setHeader('content-type', upstream.contentType)
      res.setHeader('cache-control', 'no-store')
      res.setHeader('content-length', String(upstream.body.length))
      res.end(upstream.body)
    }

    return server.register({
      kind: 'prefix',
      path: UPSTREAM_PROXY_PREFIX,
      handler: (req, res) => void handler(req, res),
    })
  })
}

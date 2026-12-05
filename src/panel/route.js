/**
 * Same-origin Host route that feeds the DSH panel.
 *
 * Security: exact path only, GET only, loopback Host + same-origin + no
 * cross-site fetch. The route exposes the bounded panel payload; it never
 * forwards the raw `/api/terminal` body and accepts no caller-selected URL.
 */
import { buildPanelPayload } from '../lib/panel.js'

export const PANEL_API_PATH = '/local-console/api/summary'

function sendJson(response, status, body) {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(text)
}

/**
 * Trust fence: loopback Host + same-origin (or no Origin) + not cross-site.
 * Returns an HTTP status to deny, or null to allow.
 *
 * @param {object} ctx Cordis context, used only for the host connection fence.
 * @param {import('node:http').IncomingMessage} req
 * @returns {number|null}
 */
export function rejectUnsafeRequest(ctx, req) {
  let authority
  try {
    authority = new URL(`http://${String(req.headers.host ?? '')}`)
  } catch {
    return 403
  }
  const hostname = authority.hostname.toLowerCase()
  const isLoopback =
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '::1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)

  const origin = req.headers.origin
  if (typeof origin === 'string' && origin && origin !== 'null') {
    let originUrl
    try {
      originUrl = new URL(origin)
    } catch {
      return 403
    }
    if (originUrl.host.toLowerCase() !== authority.host.toLowerCase()) return 403
  }
  if (String(req.headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return 403
  if (!isLoopback) {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    if (connection && typeof connection.requestRejection === 'function') {
      try {
        const code = connection.requestRejection(req)
        if (code !== undefined && code !== null && code !== false) {
          return typeof code === 'number' ? code : 403
        }
      } catch {
        return 403
      }
    } else {
      return 403
    }
  }
  return null
}

/**
 * Register the panel data route while the Host web server is composed.
 * The registration is a Cordis effect and disappears with the plugin.
 */
export function registerPanelRoute(ctx, config) {
  if (typeof ctx.inject !== 'function') return () => {}
  return ctx.inject(['webServer'], (scope) => {
    const server = scope.webServer
    if (!server || typeof server.register !== 'function') return () => {}
    const handler = async (req, res) => {
      const denied = rejectUnsafeRequest(ctx, req)
      if (denied !== null) return sendJson(res, denied, { ok: false, error: 'forbidden' })
      if (String(req.method ?? 'GET').toUpperCase() !== 'GET') {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
      }
      try {
        const payload = await buildPanelPayload(config)
        return sendJson(res, 200, payload)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return sendJson(res, 500, { ok: false, error: 'panel_unavailable', detail: message.slice(0, 200) })
      }
    }
    return server.register({
      kind: 'exact',
      path: PANEL_API_PATH,
      handler: (req, res) => void handler(req, res),
    })
  })
}

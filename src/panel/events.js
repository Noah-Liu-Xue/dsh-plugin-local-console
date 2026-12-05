/**
 * SSE live stream for the DSH panel.
 *
 * Same trust fence as the data route, same one-GET semantics: every tick reads
 * the shared snapshot cache and only writes a frame when the body actually
 * changed. That keeps an idle panel quiet instead of streaming identical JSON
 * every two seconds.
 */
import { boundPayload } from '../lib/panel.js'
import { getSnapshot } from '../lib/upstream.js'
import { rejectUnsafeRequest } from './route.js'

export const EVENTS_PATH = '/local-console/api/events'
const PING_EVERY_TICKS = 10

/** One SSE frame: `event:` + JSON `data:` + blank line. */
export function formatSseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body)
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(text)
}

/**
 * Bound the payload pushed over SSE. Reuses the panel bounder so the stream
 * and the one-shot route can never disagree about size limits.
 */
export function compactSnapshot(snapshot, config) {
  if (!snapshot.ok) {
    return {
      ok: false,
      fetched_at: snapshot.fetched_at ?? new Date().toISOString(),
      error: snapshot.error,
      hint: snapshot.hint ?? null,
      status: snapshot.status ?? null,
    }
  }
  return {
    ok: true,
    fetched_at: snapshot.fetchedAt,
    source: snapshot.source ?? 'network',
    ...boundPayload(snapshot.data, config.eventsMaxBytes),
  }
}

/**
 * Register the SSE route while the Host web server is composed.
 * The registration is a Cordis effect and disappears with the plugin.
 */
export function registerSnapshotEvents(ctx, config) {
  if (typeof ctx.inject !== 'function') return () => {}
  return ctx.inject(['webServer'], (scope) => {
    const server = scope.webServer
    if (!server || typeof server.register !== 'function') return () => {}

    const handler = async (req, res) => {
      const denied = rejectUnsafeRequest(ctx, req)
      if (denied !== null) return sendJson(res, denied, { ok: false, error: 'forbidden' })
      const method = String(req.method ?? 'GET').toUpperCase()
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' })

      res.statusCode = 200
      res.setHeader('content-type', 'text/event-stream; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.setHeader('connection', 'keep-alive')
      res.setHeader('x-accel-buffering', 'no')

      let closed = false
      let lastFrame = ''
      let ticks = 0
      const write = (chunk) => {
        if (closed) return false
        try {
          res.write(chunk)
          return true
        } catch {
          closed = true
          return false
        }
      }

      write('retry: 3000\n\n')
      write(
        formatSseFrame('hello', {
          interval_ms: config.eventsIntervalMs,
          upstream: config.upstreamUrl,
        }),
      )

      const send = async () => {
        if (closed) return
        try {
          const snapshot = await getSnapshot(config)
          const frame = formatSseFrame('snapshot', compactSnapshot(snapshot, config))
          if (frame !== lastFrame) {
            lastFrame = frame
            write(frame)
            return
          }
        } catch {
          // a failed tick must not kill the stream; the next tick retries
        }
        ticks += 1
        if (ticks % PING_EVERY_TICKS === 0) write(': ping\n\n')
      }

      await send()
      const timer = setInterval(() => {
        void send()
      }, config.eventsIntervalMs)

      const cleanup = () => {
        if (closed) return
        closed = true
        clearInterval(timer)
        try {
          res.end()
        } catch {
          /* already gone */
        }
      }
      if (typeof req.on === 'function') req.on('close', cleanup)
      if (typeof res.on === 'function') res.on('close', cleanup)
    }

    return server.register({
      kind: 'exact',
      path: EVENTS_PATH,
      handler: (req, res) => void handler(req, res),
    })
  })
}

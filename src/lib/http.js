/**
 * Minimal JSON-over-HTTP client pinned to the local dashboard.
 *
 * Security boundary: the origin is built only from a loopback host and the
 * configured port, and the request path must be one of this plugin's fixed
 * `/api/...` paths. No caller-supplied URL is ever fetched.
 */
import http from 'node:http'
import { classifyNetworkError, offlineResult } from './errors.js'

/** Hard cap on a dashboard response body (the real payload is ~150 KB). */
export const MAX_BODY_BYTES = 16 * 1024 * 1024

const SAFE_API_PATH = /^\/api\/[A-Za-z0-9._~/?=&%-]*$/

/** Absolute origin string for diagnostics (never used for arbitrary fetches). */
export function upstreamOrigin(config) {
  return config.upstreamUrl
}

/**
 * GET one fixed dashboard API path and parse JSON.
 *
 * Resolves `{ ok: true, data, status, fetched_at }` or a structured
 * `{ ok: false, error, hint, ... }`; it never rejects.
 */
export function getDashboardJson(config, apiPath) {
  if (typeof apiPath !== 'string' || !SAFE_API_PATH.test(apiPath) || apiPath.includes('..')) {
    return Promise.resolve({
      ok: false,
      fetched_at: new Date().toISOString(),
      error: 'invalid_api_path',
      hint: '内部错误：只允许固定的 /api/... 路径',
    })
  }

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const request = http.request(
      {
        host: new URL(config.upstreamUrl).hostname,
        port: new URL(config.upstreamUrl).port || 80,
        path: apiPath,
        method: 'GET',
        agent: false,
        headers: { accept: 'application/json' },
      },
      (response) => {
        const status = response.statusCode ?? 0
        const chunks = []
        let total = 0
        response.on('data', (chunk) => {
          total += chunk.length
          if (total > MAX_BODY_BYTES) {
            request.destroy(new Error('dashboard response exceeded size limit'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          if (status < 200 || status >= 300) {
            finish({
              ok: false,
              fetched_at: new Date().toISOString(),
              error: 'dashboard_http_error',
              status,
              hint: 'dashboard 返回非 2xx；不自动重启服务',
            })
            return
          }
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            finish({
              ok: true,
              fetched_at: new Date().toISOString(),
              status,
              data: JSON.parse(text),
            })
          } catch {
            finish({
              ok: false,
              fetched_at: new Date().toISOString(),
              error: 'invalid_response',
              hint: 'dashboard 返回的不是合法 JSON',
              status,
            })
          }
        })
        response.on('error', (error) => finish(offlineResult(classifyNetworkError(error))))
      },
    )

    request.setTimeout(config.requestTimeoutMs, () => {
      const error = new Error(
        `dashboard request timed out after ${config.requestTimeoutMs} ms`,
      )
      error.code = 'LOCAL_CONSOLE_TIMEOUT'
      request.destroy(error)
    })

    request.on('error', (error) => finish(offlineResult(classifyNetworkError(error))))
    request.end()
  })
}

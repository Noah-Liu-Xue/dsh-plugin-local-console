/**
 * Structured error vocabulary for the local-console tools.
 *
 * Tool bodies never throw raw exceptions outward: they convert expected
 * failures into `{ ok: false, error: <code>, ... }` canonical values, and the
 * registration wrapper converts unexpected throws into `internal_error`.
 */

/** Error thrown while validating the plugin's `Config` row. */
export class ConfigError extends Error {
  constructor(path, message) {
    super(`invalid config at ${path}: ${message}`)
    this.name = 'ConfigError'
    this.code = 'CONFIG_INVALID'
    this.path = path
  }
}

/** Map a Node network error to the stable upstream error vocabulary. */
export function classifyNetworkError(error) {
  const code = error?.code
  const message = String(error?.message ?? error ?? 'unknown error')
  if (code === 'LOCAL_CONSOLE_TIMEOUT' || /timeout|timed out/i.test(message)) {
    return {
      error: 'upstream_timeout',
      hint: 'the local service did not answer in time; this plugin never restarts it, retry later',
      detail: message,
    }
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'ENOTFOUND' ||
    code === 'EPIPE'
  ) {
    return {
      error: 'upstream_offline',
      hint: 'the local service is not running; start it yourself, this plugin will not do it',
      detail: `${code}: ${message}`,
    }
  }
  return {
    error: 'upstream_unreachable',
    hint: 'cannot reach the local service; this plugin never starts it',
    detail: message,
  }
}

/** Build the canonical offline result used by every read-only tool. */
export function offlineResult(info) {
  return {
    ok: false,
    fetched_at: new Date().toISOString(),
    error: info.error,
    hint: info.hint,
    detail: info.detail,
  }
}

/**
 * Plugin configuration: defaults, validation, and a Standard Schema facade.
 *
 * DSH's Loader accepts any Standard Schema validator as `Config`. This module
 * implements the tiny Standard Schema v1 surface by hand so the plugin keeps
 * zero runtime dependencies while still failing loudly on invalid config.
 *
 * Safety posture (deliberate, and the main thing to keep if you fork this):
 * - the upstream base URL must be loopback unless `allowRemoteUpstream` is set;
 * - `pluginDataDir` must stay inside this package, never inside the target
 *   program's business directories.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConfigError } from './errors.js'

/** Absolute directory of the installed plugin package. */
export const PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function isLoopbackHost(hostname) {
  const host = String(hostname).toLowerCase()
  if (LOOPBACK_HOSTS.has(host)) return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

function asObject(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('$', 'expected an object')
  }
  return raw
}

function readString(raw, key, fallback) {
  const value = raw[key]
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(key, 'expected a non-empty string')
  }
  return value.trim()
}

function readAbsolutePath(raw, key, fallback) {
  const value = readString(raw, key, fallback)
  if (!path.isAbsolute(value)) {
    throw new ConfigError(key, 'expected an absolute path')
  }
  return path.resolve(value)
}

function readInt(raw, key, fallback, min, max) {
  const value = raw[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(key, `expected an integer in [${min}, ${max}]`)
  }
  return value
}

function readBool(raw, key, fallback) {
  const value = raw[key]
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new ConfigError(key, 'expected a boolean')
  }
  return value
}

/**
 * Defaults are intentionally generic: a loopback service on 8765 that answers
 * a JSON snapshot. Point them anywhere with config or the env var.
 */
export function defaultConfig() {
  return {
    upstreamUrl: process.env.LOCAL_CONSOLE_BASE_URL || 'http://127.0.0.1:8765',
    snapshotPath: '/api/snapshot',
    requestTimeoutMs: 5000,
    pluginDataDir: path.join(PACKAGE_DIR, 'plugin_data'),
    panelRefreshMs: 5000,
    eventsIntervalMs: 2000,
    eventsMaxBytes: 64 * 1024,
    payloadMaxBytes: 256 * 1024,
    auditEnabled: true,
    allowRemoteUpstream: false,
  }
}

/**
 * Validate and normalize a raw config object. Pure and idempotent so it is
 * safe to call from `apply()` even when the Loader already validated it.
 */
export function normalizeConfig(rawInput) {
  const raw = asObject(rawInput)
  const defaults = defaultConfig()

  const upstreamUrl = readString(raw, 'upstreamUrl', defaults.upstreamUrl)
  let parsed
  try {
    parsed = new URL(upstreamUrl)
  } catch {
    throw new ConfigError('upstreamUrl', 'expected an absolute http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError('upstreamUrl', 'expected an absolute http(s) URL')
  }

  const allowRemoteUpstream = readBool(
    raw,
    'allowRemoteUpstream',
    defaults.allowRemoteUpstream,
  )
  if (!allowRemoteUpstream && !isLoopbackHost(parsed.hostname)) {
    throw new ConfigError(
      'upstreamUrl',
      'only loopback upstreams are allowed unless allowRemoteUpstream is true',
    )
  }

  const snapshotPath = readString(raw, 'snapshotPath', defaults.snapshotPath)
  if (!snapshotPath.startsWith('/')) {
    throw new ConfigError('snapshotPath', 'expected a site-absolute path, e.g. /api/snapshot')
  }

  const pluginDataDir = readAbsolutePath(raw, 'pluginDataDir', defaults.pluginDataDir)
  if (!isInside(PACKAGE_DIR, pluginDataDir)) {
    throw new ConfigError(
      'pluginDataDir',
      'must stay inside the plugin package directory (never in the target program business dirs)',
    )
  }

  return {
    upstreamUrl: parsed.origin,
    snapshotPath,
    pluginDataDir,
    allowRemoteUpstream,
    requestTimeoutMs: readInt(raw, 'requestTimeoutMs', defaults.requestTimeoutMs, 100, 30000),
    panelRefreshMs: readInt(raw, 'panelRefreshMs', defaults.panelRefreshMs, 2000, 60000),
    eventsIntervalMs: readInt(raw, 'eventsIntervalMs', defaults.eventsIntervalMs, 1000, 10000),
    eventsMaxBytes: readInt(raw, 'eventsMaxBytes', defaults.eventsMaxBytes, 4096, 1024 * 1024),
    payloadMaxBytes: readInt(raw, 'payloadMaxBytes', defaults.payloadMaxBytes, 4096, 4 * 1024 * 1024),
    auditEnabled: readBool(raw, 'auditEnabled', defaults.auditEnabled),
  }
}

/**
 * Dual-form validator: callable (Cordis function form) and Standard Schema v1
 * (`~standard.validate`). Both return the normalized config object.
 */
function configValidator(raw) {
  return normalizeConfig(raw)
}

configValidator['~standard'] = {
  version: 1,
  vendor: 'dsh-plugin-local-console',
  validate(value) {
    try {
      return { value: normalizeConfig(value) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { issues: [{ message }] }
    }
  },
}

/** Exported as the plugin's `Config`; validated by the Loader before `apply`. */
export const Config = configValidator

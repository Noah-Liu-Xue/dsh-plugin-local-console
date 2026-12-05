/**
 * Append-only JSONL audit for every tool invocation.
 *
 * The file lives in the plugin's own data directory (inside the plugin
 * package), never in the Python program's business directories. Only a hash of
 * the arguments is recorded, so report names or future arguments cannot leak
 * into logs. Auditing is best-effort: a failed write never breaks a tool.
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'

/** Deterministic JSON stringify (sorted object keys) for stable hashing. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/** SHA-256 hex digest of the canonical serialization of a value. */
export function hashArgs(args) {
  const canonical = args === undefined ? 'undefined' : stableStringify(args)
  return createHash('sha256').update(canonical).digest('hex')
}

/** Absolute audit file path for a normalized config. */
export function auditFilePath(config) {
  return path.join(config.pluginDataDir, 'audit.jsonl')
}

/** Append one audit record; swallows filesystem errors by design. */
export async function appendAudit(config, record) {
  if (!config.auditEnabled) return
  try {
    await mkdir(config.pluginDataDir, { recursive: true })
    await appendFile(auditFilePath(config), `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // Audit is observability, not correctness: never fail the tool call.
  }
}

/**
 * Run one tool body and append its audit line.
 *
 * `toErrorCode` maps a failed canonical value to a short stable code; only
 * that code is logged, never the full result or the arguments.
 */
export async function withAudit(config, tool, args, body) {
  const startedAt = Date.now()
  const ts = new Date(startedAt).toISOString()
  let value
  try {
    value = await body()
  } catch (error) {
    value = {
      ok: false,
      error: 'internal_error',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  const ok = value !== null && typeof value === 'object' ? value.ok === true : true
  const record = {
    ts,
    tool,
    args_hash: hashArgs(args),
    ok,
    duration_ms: Date.now() - startedAt,
  }
  if (!ok && value && typeof value === 'object' && typeof value.error === 'string') {
    record.error = value.error
  }
  await appendAudit(config, record)
  return value
}

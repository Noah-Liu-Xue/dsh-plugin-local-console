/**
 * Whitelist path handling for report reads.
 *
 * Only bare `*.md` file names directly inside the configured reports directory
 * are accepted. Absolute paths, separators, `..`, NUL bytes, non-Markdown
 * names, symlinks that leave the directory, and oversized files are rejected.
 */
import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const REPORT_NAME = /^[A-Za-z0-9._\u4e00-\u9fff()-][^\\/:*?"<>|\u0000]*\.md$/u

function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Validate the model-supplied file name without touching the filesystem. */
export function validateReportName(name) {
  if (typeof name !== 'string' || name.trim() === '') {
    return { ok: false, error: 'invalid_name', hint: '需要 reports 目录下的 .md 文件名' }
  }
  const trimmed = name.trim()
  if (trimmed.includes('\u0000')) {
    return { ok: false, error: 'invalid_name', hint: '文件名包含非法字符' }
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes(':')) {
    return { ok: false, error: 'path_escape', hint: '只接受白名单目录内的裸文件名' }
  }
  if (path.basename(trimmed) !== trimmed) {
    return { ok: false, error: 'path_escape', hint: '只接受白名单目录内的裸文件名' }
  }
  if (!trimmed.toLowerCase().endsWith('.md')) {
    return { ok: false, error: 'invalid_extension', hint: '只允许读取 .md 文件' }
  }
  if (!REPORT_NAME.test(trimmed)) {
    return { ok: false, error: 'invalid_name', hint: '文件名不符合报告命名规则' }
  }
  return { ok: true, name: trimmed }
}

/**
 * Resolve a whitelisted report file, enforcing size and symlink containment.
 *
 * Resolves `{ ok: true, absPath, size, mtimeMs }` or a structured refusal.
 */
export async function resolveReportFile(config, name) {
  const validated = validateReportName(name)
  if (!validated.ok) return validated

  const dir = path.resolve(config.reportsDir)
  const candidate = path.resolve(dir, validated.name)
  if (!isInside(dir, candidate)) {
    return { ok: false, error: 'path_escape', hint: '目标不在 reports 白名单目录内' }
  }

  let linkInfo
  try {
    linkInfo = await lstat(candidate)
  } catch {
    return { ok: false, error: 'not_found', hint: `reports/ 下没有 ${validated.name}` }
  }
  if (linkInfo.isSymbolicLink()) {
    return { ok: false, error: 'path_escape', hint: '拒绝读取符号链接' }
  }
  if (!linkInfo.isFile()) {
    return { ok: false, error: 'not_a_file', hint: '目标不是普通文件' }
  }

  try {
    const realDir = await realpath(dir)
    const realFile = await realpath(candidate)
    if (!isInside(realDir, realFile)) {
      return { ok: false, error: 'path_escape', hint: '目标真实路径越出 reports 白名单' }
    }
    const info = await stat(realFile)
    if (info.size > config.reportsReadMaxBytes) {
      return {
        ok: false,
        error: 'too_large',
        hint: `文件 ${info.size} 字节超过上限 ${config.reportsReadMaxBytes} 字节`,
        bytes: info.size,
      }
    }
    return { ok: true, absPath: realFile, size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return { ok: false, error: 'read_failed', hint: '读取报告文件失败' }
  }
}

/** List direct `*.md` files in the reports directory, newest first. */
export async function listReportFiles(config) {
  const { readdir } = await import('node:fs/promises')
  let entries
  try {
    entries = await readdir(path.resolve(config.reportsDir), { withFileTypes: true })
  } catch {
    return {
      ok: false,
      error: 'reports_dir_unavailable',
      hint: 'reports 目录不可读；插件不会创建或修改该目录',
    }
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
    try {
      const info = await stat(path.join(config.reportsDir, entry.name))
      files.push({
        name: entry.name,
        mtime: new Date(info.mtimeMs).toISOString(),
        mtime_ms: info.mtimeMs,
        bytes: info.size,
      })
    } catch {
      // A disappearing file is skipped rather than failing the whole listing.
    }
  }
  files.sort((a, b) => b.mtime_ms - a.mtime_ms)
  return { ok: true, files }
}

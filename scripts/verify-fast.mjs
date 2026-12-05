#!/usr/bin/env node
/**
 * Fast verification: every module imports cleanly and the public surface is
 * intact. No network, no DSH host — safe to run in CI and in a fresh clone.
 *
 *   node scripts/verify-fast.mjs              # imports + exports + unit tests hint
 *   node scripts/verify-fast.mjs --headless   # same, without opening anything
 */
const headless = process.argv.includes('--headless')

const MODULES = [
  '../src/index.js',
  '../src/lib/config.js',
  '../src/lib/errors.js',
  '../src/lib/http.js',
  '../src/lib/at.js',
  '../src/lib/audit.js',
  '../src/lib/panel.js',
  '../src/lib/paths.js',
  '../src/lib/tool-support.js',
  '../src/lib/upstream.js',
  '../src/panel/route.js',
  '../src/panel/proxy.js',
  '../src/panel/events.js',
  '../src/tools/snapshot.js',
]

let failed = 0

for (const spec of MODULES) {
  try {
    const mod = await import(spec)
    const exports = Object.keys(mod)
    if (exports.length === 0) {
      process.stdout.write(`FAIL ${spec}: module has no exports\n`)
      failed += 1
    } else {
      process.stdout.write(`ok   ${spec} (${exports.length} exports)\n`)
    }
  } catch (error) {
    process.stdout.write(`FAIL ${spec}: ${error.message}\n`)
    failed += 1
  }
}

const plugin = await import('../src/index.js')
const checks = [
  ['name is local-console', plugin.name === 'local-console'],
  ['inject declares tools', Array.isArray(plugin.inject) && plugin.inject.includes('tools')],
  ['apply is a function', typeof plugin.apply === 'function'],
  ['Config is callable', typeof plugin.Config === 'function'],
  ['L1 tools declared', plugin.L1_TOOL_NAMES.length > 0],
  ['no L2 tool shipped', plugin.L2_TOOL_NAMES.length === 0],
]

for (const [label, ok] of checks) {
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${label}\n`)
  if (!ok) failed += 1
}

if (headless) process.stdout.write('headless: no UI opened\n')

if (failed > 0) {
  process.stdout.write(`\n${failed} check(s) failed\n`)
  process.exit(1)
}
process.stdout.write('\nall checks passed\n')

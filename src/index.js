/**
 * local-console: a thin, read-only DSH console for a local service.
 *
 * Extension points used (verified against DSH 0.2.2-rc.3):
 * - Host plugin row from a bundle patch (`dsh.bundle.patch`);
 * - `ctx.tools.register` for L1 read-only tools;
 * - `tools/pre-execute` waterfall, only when an approval service exists (L2);
 * - `ctx.skills.register` for the bundled discipline skill.
 *
 * The target service stays the only source of truth: this plugin adapts its
 * HTTP snapshot into bounded, audited tool results and panel payloads. It
 * never starts, stops or writes the target.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Config, PACKAGE_DIR, normalizeConfig } from './lib/config.js'
import { disposeUpstream } from './lib/upstream.js'
import { registerSnapshotEvents } from './panel/events.js'
import { registerPanelRoute } from './panel/route.js'
import { registerUpstreamProxy } from './panel/proxy.js'
import { SNAPSHOT_TOOL_NAME, registerSnapshotTool } from './tools/snapshot.js'

export const name = 'local-console'
export const inject = ['tools']
export { Config }

/** Tools that are always registered (L1, no side effects). */
export const L1_TOOL_NAMES = [SNAPSHOT_TOOL_NAME]

/**
 * L2 tools are registered only when this DSH actually composes an approval
 * channel; without one they are not registered at all (fail closed, no bypass).
 * This package ships none by default — add your own here.
 */
export const L2_TOOL_NAMES = []

const SKILL_NAME = 'research-discipline'

function optionalService(ctx, service) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(service) : undefined
  } catch {
    return undefined
  }
}

/**
 * Register the bundled skill when the Host has a skills service.
 * The file is read at apply time so an installed package is self-contained.
 */
export function registerDisciplineSkill(ctx) {
  const skills = optionalService(ctx, 'skills')
  if (!skills || typeof skills.register !== 'function') return false
  const skillDir = path.join(PACKAGE_DIR, 'skills', SKILL_NAME)
  let content
  try {
    content = readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')
  } catch {
    return false
  }
  skills.register({
    name: SKILL_NAME,
    description:
      'Local research discipline: pre-register the question, separate in-sample from out-of-sample, '
      + 'subtract costs before claiming an edge, compare against a random baseline, and keep failures as '
      + 'negative constraints. Use when judging a claim, writing up an experiment, or deciding whether '
      + 'evidence is strong enough to act on.',
    whenToUse:
      'Load when the user asks to evaluate a result, write up an experiment, explain why something '
      + 'failed, or asks whether the current evidence justifies an action.',
    content,
    source: 'runtime',
    provider: 'local-console',
    resourceBase: { kind: 'directory', path: skillDir },
    invocation: { modelInvocable: true, userInvocable: true },
  })
  return true
}

export function apply(ctx, config) {
  const cfg = normalizeConfig(config ?? {})

  const disposers = [registerSnapshotTool(ctx, cfg)]

  // L2: only when an approval channel exists. Nothing is registered silently.
  if (optionalService(ctx, 'approval')) {
    // Register your approval-gated tools here and wire `tools/pre-execute`.
  }

  registerDisciplineSkill(ctx)

  // Same-origin data route + `/local-console/upstream/*` proxy + SSE stream.
  registerPanelRoute(ctx, cfg)
  registerUpstreamProxy(ctx, cfg)
  registerSnapshotEvents(ctx, cfg)

  ctx.effect(() => () => {
    for (const dispose of disposers.reverse()) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        // teardown is best-effort; the fiber also owns these registrations
      }
    }
    disposeUpstream()
  })
}

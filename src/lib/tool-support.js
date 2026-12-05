/**
 * Shared registration helper: validated JSON Schema tool + audit wrapper.
 *
 * Raw ToolDefinition (rather than the `defineTool` DSL) keeps this package
 * dependency-free; input validation is therefore owned by each tool body.
 */
import { withAudit } from './audit.js'

/** Model-facing content for a canonical JSON value. */
export function textContent(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return [{ type: 'text', text }]
}

/**
 * Register one Host tool. The body runs inside the audit wrapper and is
 * expected to resolve a canonical JSON value (never throw for expected
 * failures).
 */
export function registerTool(ctx, config, definition) {
  const { name, description, parameters, outputSchema, timeoutMs, run } = definition
  return ctx.tools.register({
    name,
    description,
    parameters,
    ...(timeoutMs ? { timeoutMs } : {}),
    output: {
      schema: outputSchema,
      render: (_args, value) => textContent(value),
    },
    execute(args, exec) {
      return withAudit(config, name, args, () => run(args ?? {}, exec))
    },
  })
}

/** Common output schema fragment for every tool in this package. */
export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    fetched_at: { type: 'string', description: 'ISO timestamp of this tool call' },
    error: { type: 'string' },
    hint: { type: 'string' },
    source: { type: 'string' },
  },
}

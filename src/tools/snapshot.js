/**
 * `local_console_snapshot`: read the configured snapshot path, bounded.
 *
 * The single L1 tool this package ships. It is the template for adding your
 * own: read one endpoint, return a bounded canonical JSON value, never throw
 * for expected failures (offline upstream is a value, not an exception).
 */
import { getSnapshot } from '../lib/upstream.js'
import { registerTool, RESULT_SCHEMA } from '../lib/tool-support.js'
import { boundPayload } from '../lib/panel.js'

export const SNAPSHOT_TOOL_NAME = 'local_console_snapshot'

export function registerSnapshotTool(ctx, config) {
  return registerTool(ctx, config, {
    name: SNAPSHOT_TOOL_NAME,
    description:
      'Read the local service snapshot (read-only). Returns a bounded JSON payload plus whether it '
      + 'came from cache or network. When the service is down it returns ok:false with a hint instead '
      + 'of throwing — this plugin never starts the service.',
    parameters: {
      type: 'object',
      properties: {
        force: {
          type: 'boolean',
          description: 'Bypass the short TTL cache and re-read the upstream now.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: RESULT_SCHEMA,
    timeoutMs: 8000,
    async run(args) {
      const snapshot = await getSnapshot(config, { force: args.force === true })
      if (!snapshot.ok) {
        return {
          ok: false,
          fetched_at: snapshot.fetched_at,
          error: snapshot.error,
          hint: snapshot.hint ?? `cannot reach ${config.upstreamUrl}`,
          source: 'upstream',
        }
      }
      return {
        ok: true,
        fetched_at: snapshot.fetchedAt,
        source: snapshot.source ?? 'network',
        ...boundPayload(snapshot.data, config.payloadMaxBytes),
      }
    },
  })
}

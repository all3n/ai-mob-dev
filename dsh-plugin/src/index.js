import { DshMobBridge } from './bridge.js'
import { createDshMobHttpServer } from './server.js'

export const name = 'aidevmob'
export const inject = {
  optional: [
    'sessions',
    'agents',
    'agentPresets',
    'sessionController',
    'workspaceRegistry',
    'sessionQuery',
    'sessionProjections',
    'sessionTitle',
    'approval',
    'userQuestions',
    'commands',
    'sessionSkillCatalog',
    'permissionPresets',
    'planMode',
    'mcpManager',
    'systemPrompt',
  ],
}

const MCP_SERVER_NAME = 'aidevmob'
const MCP_GUIDANCE =
  'Tools named `mcp__aidevmob__*` connect to the local AiDevMob mobile companion server (`aidevmob-server`). ' +
  'When starting a local web server that the user may want to preview on their phone, call `mcp__aidevmob__register_preview` with `app_name` and `port`.'

/**
 * Cordis plugin entry point for `@aidevmob/dsh-plugin`.
 *
 * Mounts the mobile HTTP API on `127.0.0.1:12543` (or `AIDEVMOB_DSH_ADDR` / `config.apiAddr`),
 * bridges DeepSeek Harness workspaces, sessions, prompts, approvals, and questions, and
 * registers the `aidevmob-server` MCP endpoint (`http://127.0.0.1:12542/mcp`) when `mcpManager` is present.
 */
export function apply(ctx, config = {}) {
  const apiAddr = String(config.apiAddr ?? process.env.AIDEVMOB_DSH_ADDR ?? '127.0.0.1:12543')
  const apiToken = String(config.apiToken ?? process.env.AIDEVMOB_API_TOKEN ?? '')
  const mcpUrl = String(config.mcpUrl ?? process.env.AIDEVMOB_MCP_URL ?? 'http://127.0.0.1:12542/mcp')
  const registerMcp = config.registerMcp !== false

  const bridge = new DshMobBridge(ctx)

  // Start the mobile HTTP bridge server inside a Cordis effect so it closes cleanly on HMR / shutdown
  ctx.effect(() => {
    const server = createDshMobHttpServer(bridge, { token: apiToken })
    const colonIdx = apiAddr.lastIndexOf(':')
    const host = colonIdx > 0 ? apiAddr.slice(0, colonIdx) : '127.0.0.1'
    const port = colonIdx > 0 ? Number.parseInt(apiAddr.slice(colonIdx + 1), 10) : 12543

    server.on('error', (err) => {
      ctx.logger?.warn?.(`aidevmob: failed to bind mobile bridge on ${host}:${port}: ${String(err)}`)
    })
    server.listen(port, host)

    return () => {
      try {
        server.close()
      } catch {
        // ignore close error
      }
    }
  }, 'aidevmob: mobile HTTP server')

  // Optionally register aidevmob-server's MCP endpoint with ctx.mcpManager
  if (registerMcp && typeof ctx.inject === 'function') {
    ctx.inject(['mcpManager'], (scope) => {
      try {
        scope.mcpManager.register(MCP_SERVER_NAME, {
          transport: 'streamable-http',
          url: mcpUrl,
          toolLoading: 'on-demand',
        })
      } catch (err) {
        scope.logger?.warn?.(`aidevmob: MCP registration skipped: ${String(err)}`)
      }
    })

    ctx.inject(['systemPrompt'], (scope) => {
      try {
        scope.systemPrompt.section({
          name: MCP_SERVER_NAME,
          order: typeof scope.systemPrompt.getSectionOrder === 'function'
            ? scope.systemPrompt.getSectionOrder('MCP_SERVERS')
            : 500,
          text: MCP_GUIDANCE,
        })
      } catch {
        // ignore if section order not available
      }
    })
  }
}

export default {
  name,
  apply,
}

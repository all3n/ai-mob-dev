import { DoubaoMobBridge } from './bridge.js'
import { createDoubaoMobHttpServer } from './server.js'

export { DoubaoMobBridge, createDoubaoMobHttpServer }

function parseListenAddr(addr) {
  const value = String(addr ?? '127.0.0.1:12546').trim()
  const separator = value.lastIndexOf(':')
  if (separator <= 0) return { host: '127.0.0.1', port: 12546 }
  const port = Number.parseInt(value.slice(separator + 1), 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid listen port in ${value}`)
  }
  return { host: value.slice(0, separator), port }
}

export function acpArgsFromEnv(env = process.env) {
  const args = ['acp', 'serve']
  if (env.DOUBAO_ACP_MODEL) args.push('--model', String(env.DOUBAO_ACP_MODEL))
  if (env.DOUBAO_ACP_EFFORT) args.push('--effort', String(env.DOUBAO_ACP_EFFORT))
  return args
}

function numberFromEnv(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export function startDoubaoBridge({
  listenAddr = process.env.AIDEVMOB_DOUBAO_ADDR ?? '127.0.0.1:12546',
  apiToken = process.env.AIDEVMOB_API_TOKEN ?? '',
  command = process.env.DOUBAO_CLI_BIN ?? 'doubao',
  args = acpArgsFromEnv(process.env),
  env = process.env,
  bridgeOptions = {},
} = {}) {
  const envOptions = {
    idleMs: numberFromEnv(env.DOUBAO_IDLE_MS, 5 * 60 * 1000),
    permissionTimeoutMs: numberFromEnv(env.DOUBAO_PERMISSION_TIMEOUT_MS, 10 * 60 * 1000),
  }
  if (env.DOUBAO_SESSION_INDEX) envOptions.sessionIndexPath = env.DOUBAO_SESSION_INDEX
  const bridge = new DoubaoMobBridge({ command, args, env, ...envOptions, ...bridgeOptions })
  const server = createDoubaoMobHttpServer(bridge, { token: apiToken })
  const { host, port } = parseListenAddr(listenAddr)
  server.listen(port, host)
  return { bridge, server, host, port }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  try {
    const { host, port, bridge } = startDoubaoBridge()
    console.log(`aidevmob-doubao-bridge listening on http://${host}:${port}`)
    const shutdown = () => {
      void bridge.close().finally(() => process.exit(0))
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  } catch (err) {
    console.error(`failed to start doubao bridge: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}

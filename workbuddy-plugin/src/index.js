import { WorkBuddyMobBridge } from './bridge.js'
import { createWorkBuddyMobHttpServer } from './server.js'

export { WorkBuddyMobBridge, createWorkBuddyMobHttpServer }

export function startWorkBuddyBridge({
  listenAddr = process.env.AIDEVMOB_WB_ADDR ?? '127.0.0.1:12544',
  cliUrl = process.env.CODEBUDDY_CLI_URL ?? 'http://127.0.0.1:8321',
  cliToken = process.env.CODEBUDDY_GATEWAY_TOKEN ?? '',
  apiToken = process.env.AIDEVMOB_API_TOKEN ?? '',
} = {}) {
  const bridge = new WorkBuddyMobBridge({ baseUrl: cliUrl, token: cliToken })
  const server = createWorkBuddyMobHttpServer(bridge, { token: apiToken })
  const separator = listenAddr.lastIndexOf(':')
  const host = separator > 0 ? listenAddr.slice(0, separator) : '127.0.0.1'
  const port = separator > 0 ? Number.parseInt(listenAddr.slice(separator + 1), 10) : 12544
  server.listen(port, host)
  return { bridge, server, host, port }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  const { host, port } = startWorkBuddyBridge()
  console.log(`aidevmob-workbuddy-bridge listening on http://${host}:${port}`)
}

import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, parseListenAddr } from './config.js'
import { createAgentGatewayServer } from './server.js'

export { loadConfig, parseListenAddr, createAgentGatewayServer }

function writePidFile(pidFile) {
  if (!pidFile) return () => {}
  try {
    fs.mkdirSync(path.dirname(pidFile), { recursive: true })
    fs.writeFileSync(pidFile, `${process.pid}\n`, 'utf8')
  } catch {
    return () => {}
  }
  process.once('exit', () => {
    try {
      if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(pidFile)
      }
    } catch {
      // pid file may already be gone
    }
  })
  return () => {}
}

export function startAgentGateway(config = loadConfig()) {
  const server = createAgentGatewayServer(config)
  const { host, port } = parseListenAddr(config.listen)
  server.listen(port, host)
  writePidFile(config.pidFile)
  return { server, config, host, port }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  try {
    const { host, port, config } = startAgentGateway()
    console.log(
      `aidevmob-agent-gateway listening on http://${host}:${port} ` +
        `(backend=${config.backend}, autoPriority=${config.autoPriority.join('>')}, ` +
        `dsh=${config.upstreams.dsh}, workbuddy=${config.upstreams.workbuddy}, doubao=${config.upstreams.doubao})`,
    )
  } catch (err) {
    console.error(`failed to start agent gateway: ${err.message}`)
    process.exitCode = 1
  }
}

#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const GATEWAY_ENTRY = path.join(REPO_ROOT, 'agent-gateway', 'src', 'index.js')
const ALLOWED_BACKENDS = new Set(['auto', 'dsh', 'workbuddy', 'doubao'])
const DEFAULT_LISTEN = '127.0.0.1:12545'
const AUTOSTART_NAME = 'AiDevMobAgentGateway'

function aiHome() {
  const override = process.env.AIDEVMOB_HOME
  return override ? path.resolve(override) : path.join(os.homedir(), '.aidevmob')
}

function envFilePath() {
  return path.join(aiHome(), 'agent-gateway.env')
}

function pidFilePath() {
  return process.env.AIDEVMOB_AGENT_PID_FILE || path.join(aiHome(), 'agent-gateway.pid')
}

function logFilePath() {
  return process.env.AIDEVMOB_AGENT_LOG_FILE || path.join(aiHome(), 'logs', 'agent-gateway.log')
}

function parseArgs(argv) {
  const args = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (!item.startsWith('--')) {
      args._.push(item)
      continue
    }
    const key = item.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next
      index += 1
    } else {
      args[key] = true
    }
  }
  return args
}

function readEnvFile(file = envFilePath()) {
  const values = {}
  if (!fs.existsSync(file)) return values
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

function writeEnvFile(values, file = envFilePath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const keys = Object.keys(values).sort()
  const lines = [
    '# AiDevMob unified agent gateway settings (managed by scripts/agent-gateway-ctl.mjs)',
    ...keys.map((key) => `${key}=${values[key] ?? ''}`),
  ]
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    // best effort on platforms without POSIX modes
  }
}

function buildConfigFromArgs(args, existing) {
  const next = { ...existing }
  if (!next.AGENT_BACKEND) next.AGENT_BACKEND = 'auto'
  if (!next.AIDEVMOB_AGENT_ADDR) next.AIDEVMOB_AGENT_ADDR = DEFAULT_LISTEN
  if (args.backend) next.AGENT_BACKEND = String(args.backend).trim().toLowerCase()
  if (!ALLOWED_BACKENDS.has(next.AGENT_BACKEND)) {
    throw new Error(`--backend must be one of: ${[...ALLOWED_BACKENDS].join(', ')}`)
  }
  if (args.addr) next.AIDEVMOB_AGENT_ADDR = String(args.addr)
  if (args.token) next.AGENT_API_TOKEN = String(args.token)
  if (args['upstream-token']) next.AGENT_UPSTREAM_TOKEN = String(args['upstream-token'])
  if (args['dsh-upstream']) next.DSH_UPSTREAM = String(args['dsh-upstream'])
  if (args['workbuddy-upstream']) next.WORKBUDDY_UPSTREAM = String(args['workbuddy-upstream'])
  if (args['doubao-upstream']) next.DOUBAO_UPSTREAM = String(args['doubao-upstream'])
  if (args['auto-priority']) next.AGENT_AUTO_PRIORITY = String(args['auto-priority'])
  if (args.allow) next.AGENT_ALLOW_BACKEND_OVERRIDE = String(args.allow)
  if (!next.AGENT_API_TOKEN) {
    const inherited = process.env.AGENT_API_TOKEN ?? process.env.AIDEVMOB_API_TOKEN
    if (inherited) next.AGENT_API_TOKEN = inherited
  }
  if (!next.AGENT_UPSTREAM_TOKEN) {
    const inherited = process.env.AGENT_UPSTREAM_TOKEN ?? process.env.AIDEVMOB_UPSTREAM_TOKEN
    if (inherited) next.AGENT_UPSTREAM_TOKEN = inherited
  }
  return next
}

function parseListen(addr) {
  const value = String(addr ?? DEFAULT_LISTEN).trim()
  const separator = value.lastIndexOf(':')
  if (separator <= 0) return { host: '127.0.0.1', port: 12545 }
  const port = Number.parseInt(value.slice(separator + 1), 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid listen address: ${value}`)
  }
  return { host: value.slice(0, separator), port }
}

function probeHost(host) {
  if (!host || host === '0.0.0.0' || host === '::' || host === '[::]') return '127.0.0.1'
  return host
}

function gatewayBaseUrl(envConfig) {
  const { host, port } = parseListen(envConfig.AIDEVMOB_AGENT_ADDR || DEFAULT_LISTEN)
  return `http://${probeHost(host)}:${port}`
}

function requestJson(urlString, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(urlString)
    } catch (err) {
      reject(err)
      return
    }
    const transport = target.protocol === 'https:' ? https : http
    const req = transport.get(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        timeout: timeoutMs,
        headers: { Accept: 'application/json' },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          let parsed = null
          try {
            parsed = JSON.parse(body)
          } catch {
            parsed = null
          }
          const status = res.statusCode ?? 0
          if (status >= 200 && status < 300) resolve(parsed ?? {})
          else reject(new Error(`HTTP ${status}`))
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function readPid() {
  try {
    const value = Number.parseInt(fs.readFileSync(pidFilePath(), 'utf8').trim(), 10)
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function removePidFile() {
  try {
    fs.unlinkSync(pidFilePath())
  } catch {
    // already removed
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function tailFile(file, lines = 12) {
  try {
    const content = fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/)
    return content.slice(-lines).join('\n')
  } catch {
    return ''
  }
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cmdConfigure(args) {
  const next = buildConfigFromArgs(args, readEnvFile())
  if (args['dry-run']) {
    console.log(`[DRY-RUN] Would write ${envFilePath()}:`)
    for (const key of Object.keys(next).sort()) {
      const value = key.includes('TOKEN') ? (next[key] ? '***' : '') : next[key]
      console.log(`  ${key}=${value}`)
    }
    return 0
  }
  writeEnvFile(next)
  console.log(`Configured ${envFilePath()} (backend=${next.AGENT_BACKEND}, listen=${next.AIDEVMOB_AGENT_ADDR})`)
  return 0
}

async function cmdStart(args) {
  const quiet = Boolean(args.quiet)
  const envConfig = readEnvFile()
  const baseUrl = gatewayBaseUrl(envConfig)
  const existing = await requestJson(`${baseUrl}/healthz`, 800).catch(() => null)
  if (existing?.status === 'ok') {
    if (!quiet) {
      console.log(`Agent gateway is already running at ${baseUrl} (pid ${readPid() ?? 'unknown'})`)
    }
    return 0
  }
  if (!fs.existsSync(GATEWAY_ENTRY)) {
    console.error(`Gateway entry not found: ${GATEWAY_ENTRY}`)
    return 1
  }
  const stalePid = readPid()
  if (stalePid && !isAlive(stalePid)) removePidFile()

  const spawnEnv = {
    ...process.env,
    ...envConfig,
    AGENT_BACKEND: envConfig.AGENT_BACKEND || 'auto',
    AIDEVMOB_AGENT_ADDR: envConfig.AIDEVMOB_AGENT_ADDR || DEFAULT_LISTEN,
    AIDEVMOB_AGENT_PID_FILE: pidFilePath(),
  }
  const logPath = logFilePath()
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const logFd = fs.openSync(logPath, 'a')
  fs.writeSync(
    logFd,
    `\n[${new Date().toISOString()}] starting agent gateway ` +
      `(backend=${spawnEnv.AGENT_BACKEND}, listen=${spawnEnv.AIDEVMOB_AGENT_ADDR})\n`,
  )
  const child = spawn(process.execPath, [GATEWAY_ENTRY], {
    cwd: REPO_ROOT,
    env: spawnEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  })
  let exited = null
  child.on('exit', (code, signal) => {
    exited = `${code ?? signal}`
  })
  child.unref()
  fs.closeSync(logFd)

  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    await delay(150)
    const health = await requestJson(`${baseUrl}/healthz`, 500).catch(() => null)
    if (health?.status === 'ok') {
      if (!quiet) {
        console.log(`Agent gateway started at ${baseUrl} (pid ${child.pid})`)
        console.log(`Settings: ${envFilePath()}`)
        console.log(`Log: ${logPath}`)
      }
      return 0
    }
    if (exited !== null) break
  }
  console.error('Agent gateway failed to start.')
  const logTail = tailFile(logPath)
  if (logTail) console.error(logTail)
  return 1
}

async function cmdStop() {
  const pid = readPid()
  if (!pid) {
    console.log('Agent gateway is not running (no pid file).')
    return 0
  }
  if (!isAlive(pid)) {
    removePidFile()
    console.log(`Removed stale pid file (pid ${pid}).`)
    return 0
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // fall through to wait / force kill
  }
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    await delay(100)
    if (!isAlive(pid)) {
      removePidFile()
      console.log(`Stopped Agent gateway (pid ${pid}).`)
      return 0
    }
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      // already gone
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  await delay(200)
  removePidFile()
  console.log(`Stopped Agent gateway (pid ${pid}).`)
  return 0
}

async function cmdRestart() {
  await cmdStop()
  return cmdStart(parseArgs([]))
}

async function cmdStatus(args) {
  const envConfig = readEnvFile()
  const baseUrl = gatewayBaseUrl(envConfig)
  let payload
  try {
    payload = await requestJson(`${baseUrl}/healthz`, 1200)
  } catch (err) {
    if (args.json) {
      console.log(JSON.stringify({ status: 'offline', url: baseUrl, error: err.message }))
    } else {
      console.log(`Agent gateway is not reachable at ${baseUrl}: ${err.message}`)
    }
    return 1
  }
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2))
    return 0
  }
  console.log(
    `Agent gateway: ${baseUrl} (healthy, ${payload.service ?? 'unknown'} ${payload.version ?? ''})`.trim(),
  )
  const resolved = payload.resolvedBackend && payload.resolvedBackend !== payload.backend
    ? `${payload.backend} -> ${payload.resolvedBackend}`
    : `${payload.backend}`
  console.log(`Default backend: ${resolved}`)
  const backends = payload.backends ?? {}
  for (const id of ['dsh', 'workbuddy', 'doubao']) {
    const item = backends[id]
    if (!item) continue
    console.log(`  ${id.padEnd(10)} ${item.available ? 'online ' : 'offline'} ${item.url}`)
  }
  return 0
}

function autostartCommand() {
  return [process.execPath, path.join(SCRIPT_DIR, 'agent-gateway-ctl.mjs'), 'start', '--quiet']
}

function installWindowsAutostart(dryRun) {
  const binDir = path.join(aiHome(), 'bin')
  const vbsPath = path.join(binDir, 'start-agent-gateway.vbs')
  const nodePath = process.execPath
  const ctlPath = path.join(SCRIPT_DIR, 'agent-gateway-ctl.mjs')
  const vbs = [
    'Set shell = CreateObject("WScript.Shell")',
    'q = Chr(34)',
    `shell.Run q & "${nodePath.replace(/"/g, '""')}" & q & " " & q & "${ctlPath.replace(/"/g, '""')}" & q & " start --quiet", 0, False`,
    '',
  ].join('\r\n')
  const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
  const regValue = `wscript.exe "${vbsPath}"`
  if (dryRun) {
    console.log(`[DRY-RUN] Would write ${vbsPath}`)
    console.log(`[DRY-RUN] Would add HKCU Run entry ${AUTOSTART_NAME} = ${regValue}`)
    return 0
  }
  fs.mkdirSync(binDir, { recursive: true })
  fs.writeFileSync(vbsPath, vbs, 'utf8')
  execFileSync(
    'reg',
    ['add', regKey, '/v', AUTOSTART_NAME, '/t', 'REG_SZ', '/d', regValue, '/f'],
    { stdio: 'pipe' },
  )
  console.log(`Installed Windows logon autostart (${AUTOSTART_NAME} -> ${vbsPath})`)
  return 0
}

function installMacAutostart(envConfig, dryRun) {
  const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.aidevmob.agent-gateway.plist')
  const envEntries = Object.entries({
    ...envConfig,
    AIDEVMOB_AGENT_PID_FILE: pidFilePath(),
  })
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `      <key>${escapeXml(key)}</key>\n      <string>${escapeXml(value)}</string>`)
    .join('\n')
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>com.aidevmob.agent-gateway</string>
    <key>ProgramArguments</key>
    <array>
      <string>${escapeXml(process.execPath)}</string>
      <string>${escapeXml(GATEWAY_ENTRY)}</string>
    </array>
    <key>WorkingDirectory</key>
    <string>${escapeXml(REPO_ROOT)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${envEntries}
    </dict>
    <key>RunAtLoad</key>
    <true/>
  </dict>
</plist>
`
  if (dryRun) {
    console.log(`[DRY-RUN] Would write ${plistPath}`)
    return 0
  }
  fs.mkdirSync(path.dirname(plistPath), { recursive: true })
  fs.writeFileSync(plistPath, plist, 'utf8')
  try {
    execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
  } catch {
    // not loaded yet
  }
  execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'pipe' })
  console.log(`Installed macOS launch agent (${plistPath})`)
  return 0
}

function systemdUnit(envConfig) {
  const envLines = Object.entries({
    ...envConfig,
    AIDEVMOB_AGENT_PID_FILE: pidFilePath(),
  })
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `Environment=${JSON.stringify(`${key}=${value}`)}`)
    .join('\n')
  return `[Unit]
Description=AiDevMob Agent Gateway
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_ROOT}
${envLines}
ExecStart=${JSON.stringify(process.execPath)} ${JSON.stringify(GATEWAY_ENTRY)}
Restart=on-failure

[Install]
WantedBy=default.target
`
}

function installLinuxAutostart(envConfig, dryRun) {
  const unitDir = path.join(os.homedir(), '.config', 'systemd', 'user')
  const unitPath = path.join(unitDir, 'aidevmob-agent-gateway.service')
  if (dryRun) {
    console.log(`[DRY-RUN] Would write ${unitPath} and enable it with systemctl --user`)
    console.log(`[DRY-RUN] Fallback autostart: ~/.config/autostart/aidevmob-agent-gateway.desktop`)
    return 0
  }
  fs.mkdirSync(unitDir, { recursive: true })
  fs.writeFileSync(unitPath, systemdUnit(envConfig), 'utf8')
  try {
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
    execFileSync('systemctl', ['--user', 'enable', '--now', 'aidevmob-agent-gateway.service'], {
      stdio: 'pipe',
    })
    console.log(`Installed and started systemd user service (${unitPath})`)
    return 0
  } catch {
    // Minimal environments without a user systemd instance: fall back to XDG autostart.
  }
  const desktopDir = path.join(os.homedir(), '.config', 'autostart')
  const desktopPath = path.join(desktopDir, 'aidevmob-agent-gateway.desktop')
  const [node, ctl, ...rest] = autostartCommand()
  const execLine = [node, ctl, ...rest].map((part) => JSON.stringify(part)).join(' ')
  const desktop = `[Desktop Entry]
Type=Application
Name=AiDevMob Agent Gateway
Exec=${execLine}
X-GNOME-Autostart-enabled=true
Terminal=false
`
  fs.mkdirSync(desktopDir, { recursive: true })
  fs.writeFileSync(desktopPath, desktop, 'utf8')
  console.log(`Installed XDG autostart entry (${desktopPath}); start now with: node ${ctl} start`)
  return 0
}

function cmdInstallAutostart(args) {
  const dryRun = Boolean(args['dry-run'])
  const next = buildConfigFromArgs(args, readEnvFile())
  if (!dryRun) writeEnvFile(next)
  if (process.platform === 'win32') return installWindowsAutostart(dryRun)
  if (process.platform === 'darwin') return installMacAutostart(next, dryRun)
  return installLinuxAutostart(next, dryRun)
}

function cmdUninstallAutostart(args) {
  const dryRun = Boolean(args['dry-run'])
  if (process.platform === 'win32') {
    const vbsPath = path.join(aiHome(), 'bin', 'start-agent-gateway.vbs')
    const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    if (dryRun) {
      console.log(`[DRY-RUN] Would delete HKCU Run entry ${AUTOSTART_NAME} and ${vbsPath}`)
      return 0
    }
    try {
      execFileSync('reg', ['delete', regKey, '/v', AUTOSTART_NAME, '/f'], { stdio: 'ignore' })
    } catch {
      // not registered
    }
    try {
      fs.unlinkSync(vbsPath)
    } catch {
      // already removed
    }
    console.log(`Removed Windows logon autostart (${AUTOSTART_NAME})`)
    return 0
  }
  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.aidevmob.agent-gateway.plist')
    if (dryRun) {
      console.log(`[DRY-RUN] Would unload and remove ${plistPath}`)
      return 0
    }
    try {
      execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
    } catch {
      // not loaded
    }
    try {
      fs.unlinkSync(plistPath)
    } catch {
      // already removed
    }
    console.log(`Removed macOS launch agent (${plistPath})`)
    return 0
  }
  const unitPath = path.join(os.homedir(), '.config', 'systemd', 'user', 'aidevmob-agent-gateway.service')
  const desktopPath = path.join(os.homedir(), '.config', 'autostart', 'aidevmob-agent-gateway.desktop')
  if (dryRun) {
    console.log(`[DRY-RUN] Would disable and remove ${unitPath} and ${desktopPath}`)
    return 0
  }
  try {
    execFileSync('systemctl', ['--user', 'disable', '--now', 'aidevmob-agent-gateway.service'], {
      stdio: 'ignore',
    })
  } catch {
    // not enabled
  }
  for (const file of [unitPath, desktopPath]) {
    try {
      fs.unlinkSync(file)
    } catch {
      // already removed
    }
  }
  try {
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' })
  } catch {
    // no user systemd
  }
  console.log('Removed Linux autostart entries')
  return 0
}

function printHelp() {
  console.log(`Usage: node scripts/agent-gateway-ctl.mjs <command> [options]

Commands:
  configure            Write ~/.aidevmob/agent-gateway.env (default backend: auto)
  start                Start the gateway in the background and wait for health
  stop                 Stop the gateway started by this tool
  restart              Stop then start
  status               Print gateway health and backend availability
  install-autostart    Configure and register gateway startup at login
  uninstall-autostart  Remove login startup registration

Options:
  --backend <auto|dsh|workbuddy|doubao>
  --addr <host:port>          Gateway listen address (default 127.0.0.1:12545)
  --token <value>             Client bearer token required by the gateway
  --upstream-token <value>    Bearer token injected into upstream requests
  --dsh-upstream <url>
  --workbuddy-upstream <url>
  --doubao-upstream <url>
  --auto-priority <a,b,c>     Backend priority used by auto
  --dry-run                   Print planned changes without writing
  --json                      Machine-readable status
  --quiet                     Suppress informational output

Environment:
  AIDEVMOB_HOME               Directory for config/pid/log (default ~/.aidevmob)
  AIDEVMOB_AGENT_ADDR         Gateway listen address when no env file is present
  AIDEVMOB_AGENT_PID_FILE     Override pid file path
  AIDEVMOB_AGENT_LOG_FILE     Override log file path
`)
}

async function main() {
  const [command = 'status', ...rest] = process.argv.slice(2)
  const args = parseArgs(rest)
  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp()
    return 0
  }
  switch (command) {
    case 'configure':
      return cmdConfigure(args)
    case 'start':
      return cmdStart(args)
    case 'stop':
      return cmdStop()
    case 'restart':
      await cmdStop()
      return cmdStart(args)
    case 'status':
      return cmdStatus(args)
    case 'install-autostart':
      return cmdInstallAutostart(args)
    case 'uninstall-autostart':
      return cmdUninstallAutostart(args)
    default:
      console.error(`Unknown command: ${command}`)
      printHelp()
      return 2
  }
}

main()
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exitCode = code
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })

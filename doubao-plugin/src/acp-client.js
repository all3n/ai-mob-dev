import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const STDERR_LIMIT = 8192
const DEFAULT_REQUEST_TIMEOUT_MS = 60000

/**
 * Error raised for ACP transport, protocol or process failures.
 *
 * `status` lets the HTTP layer surface client mistakes (for example an unavailable mode) as 4xx
 * instead of a generic 500.
 */
export class AcpClientError extends Error {
  constructor(message, { code = 0, data = undefined, status = 0, cause = undefined } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = 'AcpClientError'
    this.code = code
    this.data = data
    this.status = status
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function quoteCmdArg(value) {
  const text = String(value)
  if (!/[\s"&|<>^()]/.test(text)) return text
  return `"${text.replace(/"/g, '\\"')}"`
}

function isExecutableFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function findExecutable(command, env, platform) {
  const value = String(command ?? '').trim()
  if (!value) return null
  if (path.isAbsolute(value) || value.includes('/') || value.includes('\\')) {
    if (isExecutableFile(value)) return value
    if (platform === 'win32') {
      for (const suffix of ['.exe', '.cmd', '.bat']) {
        if (isExecutableFile(value + suffix)) return value + suffix
      }
    }
    return null
  }
  const pathValue = env.PATH ?? env.Path ?? env.path ?? ''
  const dirs = String(pathValue)
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean)
  const suffixes = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, value + suffix)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * npm creates `.cmd` shims that launch a Node script with `%dp0%`-relative paths. Reading the
 * script target lets us spawn `node script.js` directly, which avoids cmd.exe quoting entirely.
 */
function scriptFromNpmShim(shimPath) {
  try {
    const content = fs.readFileSync(shimPath, 'utf8')
    const match = content.match(/%dp0%\\([^"\r\n]+?\.(?:cjs|mjs|js))/i)
    if (!match) return null
    const scriptPath = path.resolve(path.dirname(shimPath), match[1].replace(/\\/g, path.sep))
    return isExecutableFile(scriptPath) ? scriptPath : null
  } catch {
    return null
  }
}

/**
 * Turn a user supplied CLI command (for example `doubao`) into a concrete spawn spec.
 *
 * On Windows, `.cmd`/`.bat` shims cannot be spawned with `shell: false`. We resolve the npm shim
 * to its Node entry point when possible, and otherwise fall back to `cmd.exe /d /s /c` with
 * quoted arguments so prompt text never goes through a shell.
 */
export function resolveCommand(command, args = [], { env = process.env, platform = process.platform } = {}) {
  const value = String(command ?? '').trim() || 'doubao'
  if (/\.(?:cjs|mjs|js)$/i.test(value)) {
    return { command: process.execPath, args: [value, ...args], windowsVerbatimArguments: false }
  }
  const resolved = findExecutable(value, env, platform)
  if (platform === 'win32') {
    if (resolved && /\.(?:cmd|bat)$/i.test(resolved)) {
      const script = scriptFromNpmShim(resolved)
      if (script) {
        return { command: process.execPath, args: [script, ...args], windowsVerbatimArguments: false }
      }
      const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe'
      const line = `"${resolved}" ${args.map(quoteCmdArg).join(' ')}`.trim()
      return { command: comspec, args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true }
    }
    if (resolved) {
      return { command: resolved, args, windowsVerbatimArguments: false }
    }
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe'
    const line = `${value} ${args.map(quoteCmdArg).join(' ')}`.trim()
    return { command: comspec, args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true }
  }
  return { command: resolved || value, args, windowsVerbatimArguments: false }
}

/**
 * Minimal bidirectional JSON-RPC 2.0 client for `doubao acp serve` over stdio.
 *
 * Demultiplexing rules:
 * - message with `id` and `result`/`error` resolves a pending outbound request;
 * - message with `method` and `id` is an inbound request (permissions, elicitation, fs, ...);
 * - message with `method` and no `id` is a notification.
 *
 * The stdout loop never awaits inbound request handlers, so `session/prompt` stays pending while
 * approvals and notifications continue to flow.
 */
export class AcpClient {
  constructor({
    command = 'doubao',
    args = ['acp', 'serve'],
    cwd = undefined,
    env = process.env,
    spawnImpl = nodeSpawn,
    onNotification = () => {},
    onRequest = null,
    onExit = null,
    onStderr = null,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    stderrLimit = STDERR_LIMIT,
  } = {}) {
    this.command = command
    this.args = Array.isArray(args) ? args : []
    this.cwd = cwd
    this.env = env
    this.spawnImpl = spawnImpl
    this.onNotification = onNotification
    this.onRequest = onRequest
    this.onExit = onExit
    this.onStderr = onStderr
    this.requestTimeoutMs = requestTimeoutMs
    this.stderrLimit = stderrLimit

    this.child = null
    this.seq = 0
    this.pending = new Map()
    this.exitWaiters = []
    this.buffer = ''
    this.stderr = ''
    this.exited = false
    this.closing = false
    this.initializeResult = null
  }

  start() {
    if (this.child) return this
    if (this.exited) throw new AcpClientError('doubao acp serve process has already exited')
    const spec = resolveCommand(this.command, this.args, { env: this.env })
    const child = this.spawnImpl(spec.command, spec.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    })
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => this.handleStdout(chunk))
    child.stderr?.on('data', (chunk) => this.handleStderr(chunk))
    child.once('error', (err) => this.handleProcessFailure(err))
    child.once('exit', (code, signal) => this.handleExit(code, signal))
    return this
  }

  async initialize({
    protocolVersion = 1,
    clientInfo = { name: 'aidevmob-doubao-bridge', version: '0.1.0' },
    clientCapabilities = {},
  } = {}) {
    this.start()
    const result = await this.request('initialize', {
      protocolVersion,
      clientInfo,
      clientCapabilities,
    })
    this.initializeResult = result ?? {}
    return this.initializeResult
  }

  handleStdout(chunk) {
    this.buffer += String(chunk)
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const rawLine = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (rawLine) this.handleLine(rawLine)
      newline = this.buffer.indexOf('\n')
    }
  }

  handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      // Native CLI logs occasionally share stdout; ignore non JSON-RPC lines.
      return
    }
    if (!message || typeof message !== 'object') return
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== null && message.id !== undefined
    if (typeof message.method === 'string') {
      if (hasId) {
        this.handleInboundRequest(message)
      } else {
        try {
          this.onNotification(message)
        } catch {
          // A malformed notification must not break the read loop.
        }
      }
      return
    }
    if (!hasId) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (message.error) {
      pending.reject(new AcpClientError(
        `ACP ${pending.method} failed: ${message.error.message ?? JSON.stringify(message.error)}`,
        { code: typeof message.error.code === 'number' ? message.error.code : 0, data: message.error.data },
      ))
    } else {
      pending.resolve(message.result ?? {})
    }
  }

  handleInboundRequest(message) {
    Promise.resolve()
      .then(() => {
        if (typeof this.onRequest !== 'function') {
          throw new AcpClientError(`unsupported ACP request: ${message.method}`, { code: -32601 })
        }
        return this.onRequest(message)
      })
      .then((result) => {
        try {
          this.respond(message.id, result ?? {})
        } catch {
          // The process may have exited while the handler was resolving.
        }
      })
      .catch((err) => {
        const code = Number.isInteger(err?.code) ? err.code : -32603
        try {
          this.respondError(message.id, code, err instanceof Error ? err.message : String(err))
        } catch {
          // ignore transport failures
        }
      })
  }

  handleStderr(chunk) {
    this.stderr += String(chunk)
    if (this.stderr.length > this.stderrLimit) {
      this.stderr = this.stderr.slice(-this.stderrLimit)
    }
    try {
      this.onStderr?.(chunk)
    } catch {
      // ignore logging failures
    }
  }

  stderrTail() {
    const tail = this.stderr.trim()
    if (!tail) return ''
    const lines = tail.split(/\r?\n/).slice(-5).join('\n')
    return `\n${lines}`
  }

  rejectPending(err) {
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const entry of entries) entry.reject(err)
  }

  handleProcessFailure(err) {
    if (this.exited) return
    this.exited = true
    const failure = new AcpClientError(
      `failed to launch doubao acp serve: ${err instanceof Error ? err.message : String(err)}${this.stderrTail()}`,
      { cause: err },
    )
    this.rejectPending(failure)
    for (const waiter of this.exitWaiters.splice(0)) waiter()
    try {
      this.onExit?.(null, null, failure)
    } catch {
      // ignore
    }
  }

  handleExit(code, signal) {
    if (this.exited) return
    this.exited = true
    const err = new AcpClientError(
      `doubao acp serve exited (${signal ?? code ?? 'unknown'})${this.stderrTail()}`,
    )
    this.rejectPending(err)
    for (const waiter of this.exitWaiters.splice(0)) waiter()
    try {
      this.onExit?.(code, signal, err)
    } catch {
      // ignore
    }
  }

  writeMessage(message) {
    if (!this.child || this.exited) {
      throw new AcpClientError('doubao acp serve is not running')
    }
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw new AcpClientError('doubao acp serve stdin is closed')
    }
    stdin.write(`${JSON.stringify(message)}\n`)
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      if (this.exited) {
        reject(new AcpClientError('doubao acp serve is not running'))
        return
      }
      if (!this.child) {
        try {
          this.start()
        } catch (err) {
          reject(err)
          return
        }
      }
      const id = `doubao-${++this.seq}`
      let timer = null
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          reject(new AcpClientError(`ACP ${method} timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        timer.unref?.()
      }
      this.pending.set(id, {
        method,
        resolve: (value) => {
          if (timer) clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          if (timer) clearTimeout(timer)
          reject(err)
        },
      })
      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params: params ?? {} })
      } catch (err) {
        const pending = this.pending.get(id)
        this.pending.delete(id)
        if (pending) pending.reject(err)
      }
    })
  }

  notify(method, params = {}) {
    this.writeMessage({ jsonrpc: '2.0', method, params: params ?? {} })
  }

  respond(id, result) {
    this.writeMessage({ jsonrpc: '2.0', id, result: result ?? {} })
  }

  respondError(id, code, message) {
    this.writeMessage({ jsonrpc: '2.0', id, error: { code, message: String(message ?? 'error') } })
  }

  async killTree({ signal = 'SIGTERM' } = {}) {
    const child = this.child
    if (!child || this.exited) return
    if (process.platform === 'win32' && child.pid) {
      await new Promise((resolve) => {
        const killer = nodeSpawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.once('error', () => resolve())
        killer.once('exit', () => resolve())
      })
      return
    }
    try {
      child.kill(signal)
    } catch {
      // ignore
    }
  }

  async close({ graceMs = 1500 } = {}) {
    const child = this.child
    if (!child || this.exited) return
    this.closing = true
    const exited = new Promise((resolve) => {
      if (this.exited) resolve()
      else this.exitWaiters.push(resolve)
    })
    try {
      child.stdin?.end()
    } catch {
      // ignore
    }
    const graceful = await Promise.race([
      exited.then(() => true),
      delay(graceMs).then(() => false),
    ])
    if (!graceful) {
      await this.killTree()
      await Promise.race([exited, delay(1000)])
    }
  }
}

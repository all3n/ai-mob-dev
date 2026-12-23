/**
 * Minimal client for the WorkBuddy Code CLI local HTTP service (`codebuddy --serve`).
 *
 * Two protocols are used:
 * - REST `/api/v1/*` for session discovery, replay, and jobs.
 * - ACP over `POST /api/v1/acp` for session prompts, cancellation, mode changes and tool approvals.
 */

export class CodeBuddyClientError extends Error {
  constructor(message, { status = 0, code = '', response = '' } = {}) {
    super(message)
    this.name = 'CodeBuddyClientError'
    this.status = status
    this.code = code
    this.response = response
  }
}

function unwrap(payload) {
  if (!payload || typeof payload !== 'object') return payload
  return Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload
}

function parseJson(text) {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Parse both `data: {...}` SSE frames and raw NDJSON lines used by the CLI ACP endpoint. */
export function parseJsonRpcStream(text) {
  const messages = []
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line === '[DONE]') continue
    const payload = line.startsWith('data:') ? line.slice(5).trim() : line
    const parsed = parseJson(payload)
    if (parsed && typeof parsed === 'object') messages.push(parsed)
  }
  return messages
}

export class CodeBuddyClient {
  constructor({
    baseUrl = 'http://127.0.0.1:8321',
    token = '',
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '')
    this.token = String(token ?? '')
    this.fetchImpl = fetchImpl
  }

  requestHeaders(extra = {}) {
    const headers = {
      'X-CodeBuddy-Request': '1',
      Accept: 'application/json',
      ...extra,
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    return headers
  }

  async request(method, path, body, { signal } = {}) {
    const init = {
      method,
      headers: this.requestHeaders(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      signal,
    }
    if (body !== undefined) init.body = JSON.stringify(body)
    let response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, init)
    } catch (err) {
      throw new CodeBuddyClientError(`WorkBuddy Code CLI is unreachable: ${String(err)}`)
    }
    const text = await response.text()
    const payload = parseJson(text)
    if (!response.ok) {
      const errorCode = payload?.error?.code ?? payload?.code ?? ''
      const message = payload?.error?.message ?? payload?.message ?? text
      throw new CodeBuddyClientError(`WorkBuddy Code CLI error: ${message || `HTTP ${response.status}`}`, {
        status: response.status,
        code: String(errorCode),
        response: text,
      })
    }
    return unwrap(payload)
  }

  health() {
    return this.request('GET', '/api/v1/health')
  }

  listSessions(cwd = '*') {
    return this.request('GET', `/api/v1/sessions?cwd=${encodeURIComponent(cwd)}`)
  }

  sessionReplay(sessionId, cwd) {
    // The CLI only keeps sessions of its own working directory active. Sessions from other
    // projects are addressable by replay only when their cwd is passed explicitly.
    const params = new URLSearchParams()
    if (cwd) params.set('cwd', cwd)
    const suffix = params.size ? `?${params}` : ''
    return this.request('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}/replay${suffix}`)
  }

  listJobs({ all = true, cwd } = {}) {
    const params = new URLSearchParams()
    if (all) params.set('all', 'true')
    if (cwd) params.set('cwd', cwd)
    const suffix = params.size ? `?${params}` : ''
    return this.request('GET', `/api/v1/jobs${suffix}`)
  }

  createJob(payload) {
    return this.request('POST', '/api/v1/jobs', payload)
  }

  replyJob(jobId, text) {
    return this.request('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/reply`, { text })
  }

  stopJob(jobId) {
    return this.request('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/stop`, {})
  }

  replySession(sessionId, text) {
    return this.request('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/reply`, { text })
  }

  async connectAcp() {
    return this.request('POST', '/api/v1/acp/connect', {})
  }

  async acpRequest(connectionId, message, { signal } = {}) {
    const response = await this.fetchImpl(`${this.baseUrl}/api/v1/acp`, {
      method: 'POST',
      headers: this.requestHeaders({
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'acp-connection-id': connectionId,
      }),
      body: JSON.stringify(message),
      signal,
    })
    const text = await response.text()
    const payload = parseJson(text)
    if (!response.ok) {
      throw new CodeBuddyClientError(
        `WorkBuddy Code CLI ACP error: ${payload?.error?.message ?? text ?? `HTTP ${response.status}`}`,
        { status: response.status, code: String(payload?.error?.code ?? '') }
      )
    }
    const messages = parseJsonRpcStream(text)
    const result = messages.find((item) => item.id === message.id && (item.result !== undefined || item.error !== undefined))
    if (result?.error) {
      throw new CodeBuddyClientError(`ACP ${message.method} failed: ${result.error.message ?? JSON.stringify(result.error)}`, {
        code: String(result.error.code ?? ''),
      })
    }
    return {
      result: result?.result ?? {},
      notifications: messages.filter((item) => item.method),
    }
  }

  async disconnectAcp(connectionId) {
    await this.fetchImpl(`${this.baseUrl}/api/v1/acp`, {
      method: 'DELETE',
      headers: this.requestHeaders({ 'acp-connection-id': connectionId }),
    })
  }
}

let nextAcpId = 1

/** Owns one ACP connection and routes session/update notifications back to the bridge. */
export class AcpConnection {
  constructor(client, onNotification = () => {}) {
    this.client = client
    this.onNotification = onNotification
    this.connectionId = null
    this.initializing = null
  }

  async ensure() {
    if (this.connectionId) return this.connectionId
    if (!this.initializing) {
      this.initializing = (async () => {
        const connected = await this.client.connectAcp()
        const connectionId = connected.connectionId ?? connected.id
        if (!connectionId) throw new CodeBuddyClientError('ACP connect did not return a connectionId')
        this.connectionId = connectionId
        await this.raw('initialize', {
          protocolVersion: 1,
          clientInfo: { name: 'aidevmob-workbuddy-bridge', version: '0.1.0' },
          clientCapabilities: {},
        })
        return connectionId
      })().catch((err) => {
        this.initializing = null
        this.connectionId = null
        throw err
      })
    }
    return this.initializing
  }

  async raw(method, params, { notification = false } = {}) {
    const connectionId = await this.ensure()
    const message = {
      jsonrpc: '2.0',
      ...(notification ? {} : { id: `aidevmob-${nextAcpId++}` }),
      method,
      params,
    }
    const { result, notifications } = await this.client.acpRequest(connectionId, message)
    for (const item of notifications) {
      try {
        this.onNotification(item)
      } catch {
        // A malformed notification must not fail the calling API request.
      }
    }
    return result
  }

  call(method, params) {
    return this.raw(method, params)
  }

  notify(method, params) {
    return this.raw(method, params, { notification: true })
  }

  async close() {
    if (this.connectionId) {
      try {
        await this.client.disconnectAcp(this.connectionId)
      } catch {
        // best effort
      }
      this.connectionId = null
      this.initializing = null
    }
  }
}

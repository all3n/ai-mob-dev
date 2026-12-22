#!/usr/bin/env node
/**
 * Scripted ACP agent used by tests. Speaks newline-delimited JSON-RPC 2.0 on stdio and mimics
 * the subset of `doubao acp serve` that the bridge depends on.
 *
 * Prompt keywords drive scenarios:
 * - `permission` -> inbound `session/request_permission` that must be answered by the client
 * - `question`   -> inbound `elicitation/create` request
 * - `slow`       -> waits for `session/cancel` before finishing
 * - `crash`      -> exits with code 1 mid-turn
 * Everything else streams a short thinking + text reply.
 */
import readline from 'node:readline'

const env = process.env
const sessions = new Map()
let nextSession = 1
let nextServerRequest = 1
let nextMessage = 1
const pendingClient = new Map()
const runningPrompts = new Map()

const availableModes = [
  { id: 'default', name: 'Ask when needed' },
  { id: 'auto', name: 'Ask when risky' },
  { id: 'plan', name: 'Plan mode' },
  { id: 'bypass_permissions', name: 'Allow all' },
]

if (env.FAKE_ACP_PRELOAD !== '0') {
  sessions.set('dbao-1', {
    sessionId: 'dbao-1',
    cwd: 'C:/repo/demo',
    title: 'Replay session',
    createdAt: 1700000000000,
    updatedAt: 1700000005000,
    currentModeId: 'default',
  })
  sessions.set('dbao-2', {
    sessionId: 'dbao-2',
    cwd: 'C:/repo/other',
    title: 'Second session',
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
    currentModeId: 'default',
  })
  if (env.FAKE_ACP_SCRATCH === '1') {
    sessions.set('dbao-scratch', {
      sessionId: 'dbao-scratch',
      cwd: 'C:/Users/test/AppData/Local/Temp/doubao-probe-abc123',
      title: '检查临时目录脚本',
      createdAt: 1700000002000,
      updatedAt: 1700000008000,
      currentModeId: 'default',
    })
  }
  nextSession = 3
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function notify(sessionId, update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
}

function askClient(method, params) {
  return new Promise((resolve, reject) => {
    const id = `srv-${nextServerRequest++}`
    pendingClient.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

function rpcError(code, message) {
  return { code, message }
}

function modesResult(session) {
  return {
    sessionId: session.sessionId,
    modes: {
      currentModeId: session.currentModeId,
      availableModes,
    },
    configOptions: [],
  }
}

function sendCommands(sessionId) {
  notify(sessionId, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [
      { name: 'compact', description: 'Compact the conversation', input: { hint: '' } },
      { name: 'review', description: 'Review changes', input: { hint: '<path>' } },
    ],
  })
}

async function handlePrompt(sessionId, prompt) {
  const session = sessions.get(sessionId)
  if (!session) throw rpcError(-32002, 'session not found')
  const text = (Array.isArray(prompt) ? prompt : []).map((part) => String(part?.text ?? '')).join(' ')

  if (text.includes('crash')) {
    setTimeout(() => process.exit(1), 10)
    return await new Promise(() => {})
  }

  if (text.includes('slow')) {
    return await new Promise((resolve) => {
      runningPrompts.set(sessionId, resolve)
    })
  }

  if (text.includes('permission')) {
    const toolCallId = `call-perm-${nextMessage++}`
    notify(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Bash',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'rm -rf tmp' },
    })
    let response
    try {
      response = await askClient('session/request_permission', {
        sessionId,
        toolCall: {
          toolCallId,
          title: 'Bash',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'rm -rf tmp' },
        },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
          { optionId: 'reject-always', name: 'Always reject', kind: 'reject_always' },
        ],
      })
    } catch (err) {
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `Permission failed: ${err.message}` },
      })
      return { stopReason: 'cancelled' }
    }
    const outcome = response?.outcome ?? {}
    if (outcome.outcome === 'selected' && !String(outcome.optionId ?? '').startsWith('reject')) {
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: `decision ${outcome.optionId}` } }],
      })
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `Approved via ${outcome.optionId}` },
      })
      return { stopReason: 'end_turn' }
    }
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'cancelled' } }],
    })
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Permission cancelled' },
    })
    return { stopReason: 'cancelled' }
  }

  if (text.includes('question')) {
    let response
    try {
      response = await askClient('elicitation/create', {
        sessionId,
        message: 'Pick options',
        requestedSchema: {
          type: 'object',
          properties: {
            target: { type: 'string', title: 'Target', description: 'Where?', enum: ['prod', 'staging'] },
            confirm: { type: 'boolean', title: 'Confirm' },
          },
          required: ['target'],
        },
      })
    } catch (err) {
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `Question failed: ${err.message}` },
      })
      return { stopReason: 'end_turn' }
    }
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `Answered: ${JSON.stringify(response)}` },
    })
    return { stopReason: 'end_turn' }
  }

  notify(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } })
  notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } })
  notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } })
  return { stopReason: 'end_turn' }
}

async function handleRequest(message) {
  const { id, method, params = {} } = message

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      },
    })
    return
  }

  if (method === 'session/list') {
    if (env.FAKE_LIST_UNSUPPORTED === '1') {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'session/list not supported' } })
      return
    }
    const sessionsList = [...sessions.values()].map((session) => ({
      sessionId: session.sessionId,
      cwd: session.cwd,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }))
    send({ jsonrpc: '2.0', id, result: { sessions: sessionsList } })
    return
  }

  if (method === 'session/new') {
    const sessionId = `dbao-${nextSession++}`
    const now = Date.now()
    const session = {
      sessionId,
      cwd: String(params.cwd ?? params.workingDirectory ?? ''),
      title: 'New Session',
      createdAt: now,
      updatedAt: now,
      currentModeId: 'default',
    }
    sessions.set(sessionId, session)
    sendCommands(sessionId)
    send({ jsonrpc: '2.0', id, result: modesResult(session) })
    return
  }

  if (method === 'session/load') {
    const session = sessions.get(String(params.sessionId ?? ''))
    if (!session) {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'session not found' } })
      return
    }
    if (params.cwd && String(params.cwd) !== session.cwd) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `cwd mismatch: ${params.cwd} != ${session.cwd}` } })
      return
    }
    notify(session.sessionId, {
      sessionUpdate: 'user_message_chunk',
      messageId: 'u-replay',
      content: { type: 'text', text: 'Check tests' },
    })
    notify(session.sessionId, {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'a-replay',
      content: { type: 'text', text: 'Considering' },
    })
    notify(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'a-replay',
      content: { type: 'text', text: 'Replayed reply' },
    })
    notify(session.sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-replay',
      title: 'Read',
      kind: 'read',
      status: 'completed',
      rawInput: { path: 'README.md' },
      rawOutput: { text: 'ok' },
    })
    sendCommands(session.sessionId)
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: session.sessionId,
        modes: { currentModeId: session.currentModeId, availableModes },
        title: session.title,
      },
    })
    return
  }

  if (method === 'session/prompt') {
    const sessionId = String(params.sessionId ?? '')
    handlePrompt(sessionId, params.prompt).then(
      (result) => send({ jsonrpc: '2.0', id, result }),
      (err) => send({ jsonrpc: '2.0', id, error: { code: err?.code ?? -32603, message: err?.message ?? String(err) } }),
    )
    return
  }

  if (method === 'session/set_mode') {
    const session = sessions.get(String(params.sessionId ?? ''))
    if (!session) {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'session not found' } })
      return
    }
    const modeId = String(params.modeId ?? '')
    if (!availableModes.some((mode) => mode.id === modeId)) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown mode ${modeId}` } })
      return
    }
    session.currentModeId = modeId
    notify(session.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: modeId })
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }

  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
}

function handleNotification(message) {
  const { method, params = {} } = message
  if (method === 'session/cancel') {
    const sessionId = String(params.sessionId ?? '')
    const resolve = runningPrompts.get(sessionId)
    if (resolve) {
      runningPrompts.delete(sessionId)
      resolve({ stopReason: 'cancelled' })
    }
    return
  }
  if (method === 'initialized') return
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    return
  }
  if (typeof message.method === 'string') {
    if (message.id === undefined || message.id === null) {
      handleNotification(message)
      return
    }
    handleRequest(message)
    return
  }
  if (message.id === undefined || message.id === null) return
  const pending = pendingClient.get(message.id)
  if (!pending) return
  pendingClient.delete(message.id)
  if (message.error) pending.reject(new Error(message.error.message ?? 'client error'))
  else pending.resolve(message.result ?? {})
})
rl.on('close', () => {
  process.exit(0)
})

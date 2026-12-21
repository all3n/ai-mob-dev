#!/usr/bin/env node
/**
 * Fixture-driven ACP agent. Replays the shapes captured from the real `doubao acp serve`
 * (2.41.1 on Windows) stored in test/fixtures/live-acp-2.41.1.json:
 * - `session/list` entries only have sessionId/cwd/title and an ISO `updatedAt` string
 * - live prompts never send `user_message_chunk`; `session/load` replays it instead
 * - `session/request_permission` only offers `allow_once` and `reject_once`
 * - mode changes emit `current_mode_update` plus `config_option_update`
 * - model changes go through `session/set_model`; `session/set_config_option` handles others
 */
import fs from 'node:fs'
import readline from 'node:readline'

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/live-acp-2.41.1.json', import.meta.url), 'utf8'))
const availableModes = fixture.sessionNew.modes.availableModes
const sessions = new Map()
const pendingClient = new Map()
const runningPrompts = new Map()
let nextServerRequest = 1

sessions.set('live-session-1', {
  sessionId: 'live-session-1',
  cwd: fixture.sessionListAfter.sessions[0].cwd,
  title: fixture.sessionListAfter.sessions[0].title,
  updatedAt: fixture.sessionListAfter.sessions[0].updatedAt,
  currentModeId: fixture.sessionNew.modes.currentModeId,
  configOptions: structuredClone(fixture.sessionNew.configOptions),
  loaded: false,
})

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

function permissionOptionForMode(modeId) {
  if (modeId === 'auto') return 'ask_risky'
  if (modeId === 'bypass_permissions') return 'always_allow'
  return 'ask_always'
}

function configUpdate(session) {
  return {
    sessionUpdate: 'config_option_update',
    configOptions: session.configOptions.map((option) =>
      option.id === '_permissions'
        ? { ...option, currentValue: permissionOptionForMode(session.currentModeId) }
        : option),
  }
}

function setMode(session, modeId) {
  session.currentModeId = modeId
  notify(session.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: modeId })
  const update = configUpdate(session)
  session.configOptions = update.configOptions
  notify(session.sessionId, update)
}

function listSessions() {
  return [...sessions.values()].map((session) => ({
    sessionId: session.sessionId,
    cwd: session.cwd,
    title: session.title,
    // The real CLI omits createdAt and returns updatedAt as an ISO string.
    updatedAt: session.updatedAt,
  }))
}

function sendCommands(sessionId) {
  notify(sessionId, { ...fixture.commandsUpdate, sessionId })
}

async function handlePrompt(sessionId, prompt) {
  const session = sessions.get(sessionId)
  if (!session) throw { code: -32002, message: 'session not found' }
  const text = (Array.isArray(prompt) ? prompt : []).map((part) => String(part?.text ?? '')).join(' ')
  session.updatedAt = new Date().toISOString()

  if (text.includes('slow') || text.includes('cancel')) {
    return await new Promise((resolve) => runningPrompts.set(sessionId, resolve))
  }

  if (text.includes('permission') || text.includes('probe')) {
    const permission = structuredClone(fixture.permissionRequest)
    permission.sessionId = sessionId
    // Everything before the permission request is emitted first (thought chunks + pending tool call).
    const before = fixture.liveUpdates.slice(0, 3)
    for (const update of before) notify(sessionId, update)
    const response = await askClient('session/request_permission', permission)
    const outcome = response?.outcome ?? {}
    if (outcome.outcome === 'selected' && String(outcome.optionId ?? '').startsWith('allow')) {
      for (const update of fixture.liveUpdates.slice(3)) notify(sessionId, update)
      return fixture.promptResult
    }
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: fixture.permissionRequest.toolCall.toolCallId,
      status: 'failed',
      rawOutput: 'rejected',
    })
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'msg-perm-denied',
      content: { type: 'text', text: 'Permission rejected' },
    })
    return { stopReason: 'cancelled' }
  }

  notify(sessionId, { sessionUpdate: 'agent_thought_chunk', messageId: 'msg-thought', content: { type: 'text', text: '思考中' } })
  notify(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'msg-reply', content: { type: 'text', text: '你好，' } })
  notify(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'msg-reply', content: { type: 'text', text: '这是回复' } })
  return fixture.promptResult
}

async function handleRequest(message) {
  const { id, method, params = {} } = message
  try {
    if (method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: fixture.initialize })
      return
    }
    if (method === 'session/list') {
      send({ jsonrpc: '2.0', id, result: { sessions: listSessions() } })
      return
    }
    if (method === 'session/new') {
      const sessionId = 'live-session-new'
      const now = new Date().toISOString()
      const session = {
        sessionId,
        cwd: String(params.cwd ?? ''),
        title: 'New Session',
        updatedAt: now,
        currentModeId: fixture.sessionNew.modes.currentModeId,
        configOptions: structuredClone(fixture.sessionNew.configOptions),
        loaded: true,
      }
      sessions.set(sessionId, session)
      sendCommands(sessionId)
      send({
        jsonrpc: '2.0',
        id,
        result: {
          ...fixture.sessionNew,
          sessionId,
          modes: { currentModeId: session.currentModeId, availableModes },
          configOptions: session.configOptions,
        },
      })
      return
    }
    if (method === 'session/load') {
      const session = sessions.get(String(params.sessionId ?? ''))
      if (!session) {
        send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'session not found' } })
        return
      }
      if (!session.loaded) {
        for (const update of fixture.replayUpdates) notify(session.sessionId, update)
        sendCommands(session.sessionId)
        session.loaded = true
      }
      send({
        jsonrpc: '2.0',
        id,
        result: {
          ...fixture.sessionLoadResult,
          modes: { currentModeId: session.currentModeId, availableModes },
          configOptions: session.configOptions,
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
      if (!session) throw { code: -32002, message: 'session not found' }
      const modeId = String(params.modeId ?? '')
      if (!availableModes.some((mode) => mode.id === modeId)) throw { code: -32602, message: `unknown mode ${modeId}` }
      setMode(session, modeId)
      send({ jsonrpc: '2.0', id, result: fixture.setModeResult })
      return
    }
    if (method === 'session/set_config_option') {
      const session = sessions.get(String(params.sessionId ?? ''))
      if (!session) throw { code: -32002, message: 'session not found' }
      const configId = String(params.configId ?? '')
      const value = String(params.value ?? '')
      if (!configId || value === '') throw { code: -32602, message: 'Invalid params' }
      const option = session.configOptions.find((entry) => entry.id === configId)
      if (!option) throw { code: -32602, message: `unknown config option ${configId}` }
      if (configId === '_permissions') {
        const modeId = { ask_always: 'default', ask_risky: 'auto', always_allow: 'bypass_permissions' }[value] ?? 'default'
        setMode(session, modeId)
      } else {
        option.currentValue = value
        notify(session.sessionId, { sessionUpdate: 'config_option_update', configOptions: session.configOptions })
      }
      send({ jsonrpc: '2.0', id, result: { configOptions: session.configOptions } })
      return
    }
    if (method === 'session/set_model') {
      const session = sessions.get(String(params.sessionId ?? ''))
      if (!session) throw { code: -32002, message: 'session not found' }
      const model = session.configOptions.find((option) => option.id === 'model')
      if (model) model.currentValue = String(params.modelId ?? model.currentValue)
      notify(session.sessionId, { sessionUpdate: 'config_option_update', configOptions: session.configOptions })
      send({ jsonrpc: '2.0', id, result: fixture.setModelResult })
      return
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: err?.code ?? -32603, message: err?.message ?? String(err) } })
  }
}

function handleNotification(message) {
  const { method, params = {} } = message
  if (method === 'session/cancel') {
    const sessionId = String(params.sessionId ?? '')
    const resolve = runningPrompts.get(sessionId)
    if (resolve) {
      runningPrompts.delete(sessionId)
      resolve(fixture.cancelResult)
    }
  }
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
rl.on('close', () => process.exit(0))

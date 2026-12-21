#!/usr/bin/env node
/**
 * Phase 0 follow-up probe: mode switching, config options, cancellation and elicitation.
 * Writes JSONL to <outDir>/extra.jsonl. Development/verification tool only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AcpClient } from '../src/acp-client.js'

const outDir = process.argv[2] ?? path.join(os.tmpdir(), 'doubao-acp-probe')
fs.mkdirSync(outDir, { recursive: true })
const logFile = path.join(outDir, 'extra.jsonl')
fs.writeFileSync(logFile, '')
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-probe-extra-'))
const command = process.env.DOUBAO_CLI_BIN ?? 'doubao'

function record(kind, payload) {
  fs.appendFileSync(logFile, `${JSON.stringify({ time: new Date().toISOString(), kind, payload })}\n`)
}
function short(value, max = 220) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text && text.length > max ? `${text.slice(0, max)}…` : text ?? ''
}
function log(kind, detail) { console.log(`[${kind}] ${short(detail)}`) }

let questionSeen = false
const client = new AcpClient({
  command,
  cwd: workDir,
  env: process.env,
  requestTimeoutMs: 120000,
  onNotification: (message) => {
    record('notification', message)
    const update = message.params?.update ?? {}
    const kind = update.sessionUpdate ?? message.method
    const text = update.content?.text ?? ''
    log('update', `${kind}${text ? ` :: ${short(text, 100)}` : ''}`)
  },
  onRequest: async (message) => {
    record('inbound-request', message)
    log('inbound', `${message.method} ${short(message.params)}`)
    if (message.method === 'session/request_permission') {
      const options = message.params?.options ?? []
      const allow = options.find((o) => /allow/i.test(String(o.kind ?? ''))) ?? options[0]
      return { outcome: { outcome: 'selected', optionId: allow?.optionId ?? 'allow_once' } }
    }
    if (message.method === 'elicitation/create') {
      questionSeen = true
      const props = message.params?.requestedSchema?.properties ?? {}
      const content = {}
      for (const [key, def] of Object.entries(props)) {
        if (Array.isArray(def?.enum) && def.enum.length) content[key] = def.enum[0]
        else if (def?.type === 'boolean') content[key] = true
        else content[key] = 'A'
      }
      return { action: 'accept', content }
    }
    throw Object.assign(new Error(`unhandled ${message.method}`), { code: -32601 })
  },
  onStderr: (chunk) => record('stderr', String(chunk)),
})

async function call(method, params, { notify = false, timeoutMs } = {}) {
  record('outbound', { method, params, notify })
  const started = Date.now()
  try {
    if (notify) {
      client.notify(method, params)
      return { ok: true, result: null }
    }
    const result = await client.request(method, params, { timeoutMs })
    record('response', { method, result, elapsedMs: Date.now() - started })
    return { ok: true, result }
  } catch (err) {
    const error = { message: err?.message, code: err?.code, data: err?.data }
    record('error', { method, error, elapsedMs: Date.now() - started })
    return { ok: false, error }
  }
}

async function main() {
  log('init', await call('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'aidevmob-doubao-bridge', version: '0.1.0' },
    clientCapabilities: {},
  }).then((r) => (r.ok ? 'ok' : r.error.message)))

  const created = await call('session/new', { cwd: workDir, mcpServers: [] })
  if (!created.ok) {
    log('session/new', created.error)
    return
  }
  const sessionId = created.result.sessionId
  log('session/new', `sessionId=${sessionId}`)

  for (const modeId of ['auto', 'plan', 'default']) {
    const res = await call('session/set_mode', { sessionId, modeId })
    log('set_mode', `${modeId} ok=${res.ok} ${res.ok ? short(res.result) : res.error.message}`)
    await new Promise((resolve) => setTimeout(resolve, 800))
    const detail = await call('session/list', {})
    const entry = detail.ok ? (detail.result.sessions ?? []).find((s) => s.sessionId === sessionId) : null
    record('list-check', entry ?? null)
  }

  const configTests = [
    ['session/set_config_option', { sessionId, configId: '_permissions', value: 'ask_risky' }],
    ['session/set_config_option', { sessionId, configId: 'effort', value: 'low' }],
    ['session/set_config_option', { sessionId, modelId: '9', value: '9' }],
    ['session/set_model', { sessionId, modelId: '9' }],
  ]
  for (const [method, params] of configTests) {
    const res = await call(method, params)
    log('config', `${method} ${JSON.stringify(params)} => ${res.ok ? short(res.result ?? {}) : `${res.error.code} ${res.error.message}`}`)
  }

  // Elicitation attempt: ask the agent to use its user-question tool if it has one.
  const ask = await call('session/prompt', {
    sessionId,
    prompt: [{
      type: 'text',
      text: '请不要直接回答，先使用你的提问/澄清工具（如果有结构化提问能力的话）让我在 A、B 两个方案中二选一，等我回答后再给出结论。如果没有任何结构化提问工具，请直接说明。',
    }],
  }, { timeoutMs: 120000 })
  log('elicitation-prompt', `ok=${ask.ok} stop=${ask.ok ? ask.result?.stopReason : ask.error.message} sawQuestion=${questionSeen}`)

  // Cancellation test: start a long prompt, cancel once streaming begins.
  const promptPromise = call('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: '请写一篇 2000 字以上的长文章，主题是海洋，尽量详细，不要省略。' }],
  }, { timeoutMs: 120000 })
  await new Promise((resolve) => setTimeout(resolve, 4000))
  const cancel = await call('session/cancel', { sessionId }, { notify: true })
  log('cancel', `notified=${cancel.ok}`)
  const promptResult = await promptPromise
  log('cancel-result', promptResult.ok ? `stopReason=${promptResult.result?.stopReason}` : promptResult.error.message)

  await client.close()
  log('done', logFile)
}

main().catch((err) => {
  record('fatal', { message: err?.message, stack: err?.stack })
  console.error(err)
  process.exitCode = 1
})

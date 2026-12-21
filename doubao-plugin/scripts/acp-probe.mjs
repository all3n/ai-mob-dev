#!/usr/bin/env node
/**
 * Phase 0 protocol probe for `doubao acp serve`.
 *
 * Runs the real CLI over stdio, exercises the methods the bridge depends on and records every
 * JSON-RPC message in both directions as JSONL so bridge assumptions can be checked against
 * reality. Nothing here is imported by the bridge; it is a development/verification tool.
 *
 * Usage: node scripts/acp-probe.mjs [outputDir]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AcpClient } from '../src/acp-client.js'

const outDir = process.argv[2] ?? path.join(os.tmpdir(), 'doubao-acp-probe')
fs.mkdirSync(outDir, { recursive: true })
const logFile = path.join(outDir, 'probe.jsonl')
fs.writeFileSync(logFile, '')

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-probe-cwd-'))
const command = process.env.DOUBAO_CLI_BIN ?? 'doubao'

function record(kind, payload) {
  const entry = { time: new Date().toISOString(), kind, payload }
  fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
}

function short(value, max = 220) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function log(kind, detail) {
  console.log(`[${kind}] ${short(detail)}`)
}

function makeRequestHandler(label) {
  return async (message) => {
    record(`${label}:inbound-request`, message)
    log(`${label}:inbound`, `${message.method} ${short(message.params)}`)
    const params = message.params ?? {}
    switch (message.method) {
      case 'session/request_permission': {
        const options = Array.isArray(params.options) ? params.options : []
        const preferred = options.find((option) => /allow/i.test(String(option.kind ?? '')))
          ?? options.find((option) => /allow/i.test(String(option.optionId ?? option.id ?? '')))
          ?? options[0]
        const optionId = preferred?.optionId ?? preferred?.id ?? 'allow_once'
        log(`${label}:approval`, `toolCall=${short(params.toolCall?.title ?? params.toolCall?.kind ?? '')} -> ${optionId} (options=${options.map((o) => `${o.optionId ?? o.id}:${o.kind ?? ''}`).join(',')})`)
        return { outcome: { outcome: 'selected', optionId } }
      }
      case 'elicitation/create': {
        const schema = params.requestedSchema ?? params.schema ?? {}
        const properties = schema.properties ?? {}
        const content = {}
        for (const [key, def] of Object.entries(properties)) {
          if (Array.isArray(def?.enum) && def.enum.length > 0) content[key] = def.enum[0]
          else if (def?.type === 'boolean') content[key] = true
          else if (def?.type === 'number' || def?.type === 'integer') content[key] = 1
          else if (def?.type === 'array') content[key] = []
          else content[key] = 'probe'
        }
        log(`${label}:elicitation`, `schema=${short(schema, 500)} -> accept ${short(content)}`)
        return { action: 'accept', content }
      }
      case 'fs/read_text_file': {
        const text = fs.readFileSync(String(params.path), 'utf8')
        return { content: text }
      }
      case 'fs/write_text_file': {
        fs.writeFileSync(String(params.path), String(params.content ?? ''), 'utf8')
        return {}
      }
      default:
        log(`${label}:unhandled`, message.method)
        throw Object.assign(new Error(`probe does not implement ${message.method}`), { code: -32601 })
    }
  }
}

function makeClient(label, extra = {}) {
  let client
  client = new AcpClient({
    command,
    cwd: workDir,
    env: process.env,
    requestTimeoutMs: 240000,
    onNotification: (message) => {
      record(`${label}:notification`, message)
      const update = message.params?.update ?? message.params ?? {}
      const kind = update.sessionUpdate ?? message.method
      const text = update.content?.text ?? update.delta ?? ''
      log(`${label}:update`, `${kind}${text ? ` :: ${short(text, 120)}` : ''}`)
      extra.onNotification?.(message)
    },
    onRequest: makeRequestHandler(label),
    onStderr: (chunk) => record(`${label}:stderr`, String(chunk)),
    onExit: (code, signal, err) => {
      record(`${label}:exit`, { code, signal, message: err?.message })
      log(`${label}:exit`, `code=${code} signal=${signal}`)
    },
  })
  return client
}

async function call(label, client, method, params = {}, timeoutMs) {
  record(`${label}:outbound-request`, { method, params })
  const started = Date.now()
  try {
    const result = await client.request(method, params, { timeoutMs })
    record(`${label}:outbound-response`, { method, result, elapsedMs: Date.now() - started })
    return { ok: true, result }
  } catch (err) {
    const failure = {
      method,
      message: err?.message,
      code: err?.code,
      data: err?.data,
      elapsedMs: Date.now() - started,
    }
    record(`${label}:outbound-error`, failure)
    return { ok: false, error: failure }
  }
}

async function main() {
  console.log(`probe workDir: ${workDir}`)
  console.log(`probe log: ${logFile}`)

  // --- Session 1: initialize, new session, list, prompt with tool calls ---
  const client = makeClient('s1')
  let protocolVersion = 1
  let init = await call('s1', client, 'initialize', {
    protocolVersion,
    clientInfo: { name: 'aidevmob-doubao-bridge', version: '0.1.0' },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
  })
  if (!init.ok) {
    record('s1:initialize-failed', init.error)
    console.log('initialize failed:', JSON.stringify(init.error))
    await client.close()
    return
  }
  log('s1:init', `agent=${short(init.result?.agentInfo ?? init.result?.agentCapabilities)} protocol=${init.result?.protocolVersion}`)

  const created = await call('s1', client, 'session/new', { cwd: workDir, mcpServers: [] })
  if (!created.ok) {
    console.log('session/new failed:', JSON.stringify(created.error))
    await client.close()
    return
  }
  const sessionId = created.result?.sessionId ?? created.result?.session_id ?? created.result?.id
  log('s1:new', `sessionId=${sessionId} modes=${short(created.result?.availableModes ?? created.result?.modes)}`)
  if (!sessionId) {
    await client.close()
    return
  }

  const listed = await call('s1', client, 'session/list', {})
  log('s1:list', listed.ok
    ? `keys=${Object.keys(listed.result ?? {}).join(',')} count=${(listed.result?.sessions ?? listed.result?.items ?? []).length}`
    : `error ${listed.error.message}`)

  const prompt = await call('s1', client, 'session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: '请在当前目录创建文件 probe.txt，内容为 hello，然后读取它确认内容，最后用一句话总结你做了什么。' }],
  }, 240000)
  log('s1:prompt', `ok=${prompt.ok} stopReason=${prompt.result?.stopReason ?? prompt.error?.message}`)

  const listedAfter = await call('s1', client, 'session/list', {})
  if (listedAfter.ok) {
    const sessions = listedAfter.result?.sessions ?? listedAfter.result?.items ?? []
    log('s1:list-after', `count=${sessions.length} first=${short(sessions[0])}`)
  } else {
    log('s1:list-after', `error ${listedAfter.error.message}`)
  }

  console.log('=== workDir contents ===', fs.readdirSync(workDir))
  await client.close()

  // --- Session 2: fresh process, initialize then session/load replay ---
  const client2 = makeClient('s2')
  const init2 = await call('s2', client2, 'initialize', {
    protocolVersion,
    clientInfo: { name: 'aidevmob-doubao-bridge', version: '0.1.0' },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
  })
  if (init2.ok) {
    const loaded = await call('s2', client2, 'session/load', { sessionId, cwd: workDir, mcpServers: [] })
    log('s2:load', loaded.ok ? `ok keys=${Object.keys(loaded.result ?? {}).join(',')}` : `error ${loaded.error.message}`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const listed2 = await call('s2', client2, 'session/list', {})
    log('s2:list', listed2.ok
      ? `count=${(listed2.result?.sessions ?? listed2.result?.items ?? []).length}`
      : `error ${listed2.error.message}`)
  }
  await client2.close()

  console.log(`DONE log=${logFile}`)
}

main().catch((err) => {
  record('probe:fatal', { message: err?.message, stack: err?.stack })
  console.error('probe failed:', err)
  process.exitCode = 1
})

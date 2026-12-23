import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DoubaoMobBridge } from '../src/bridge.js'
import { createDoubaoMobHttpServer } from '../src/server.js'
import { resolveCommand } from '../src/acp-client.js'

const fakeAcpScript = fileURLToPath(new URL('./fake-acp-server.mjs', import.meta.url))
const JSON_HEADERS = { 'Content-Type': 'application/json' }

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections?.()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

function createBridge(t, { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-bridge-')), overrides = {} } = {}) {
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  })
  const bridge = new DoubaoMobBridge({
    command: process.execPath,
    args: [fakeAcpScript],
    sessionIndexPath: path.join(dir, 'sessions.json'),
    cwd: dir,
    idleMs: 0,
    permissionTimeoutMs: 0,
    requestTimeoutMs: 5000,
    ...overrides,
  })
  t.after(() => bridge.close())
  return { bridge, dir }
}

async function createApi(t, bridge, options) {
  const api = await listen(createDoubaoMobHttpServer(bridge, options))
  t.after(() => api.close())
  return api
}

async function getJson(url) {
  const response = await fetch(url)
  return { status: response.status, body: await response.json() }
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload ?? {}),
  })
  return { status: response.status, body: await response.json() }
}

function startPrompt(api, sessionId, payload) {
  return postJson(`${api.url}/api/v1/dsh/sessions/${encodeURIComponent(sessionId)}/prompt`, payload)
}

async function waitFor(check, { timeout = 6000, interval = 25 } = {}) {
  const deadline = Date.now() + timeout
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (err) {
      lastError = err
    }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  throw lastError ?? new Error('waitFor timed out')
}

test('lists ACP sessions, replays history, exposes capabilities and switches modes', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)

  const health = await getJson(`${api.url}/healthz`)
  assert.equal(health.body.service, 'aidevmob-doubao-bridge')
  assert.equal(health.body.backend, 'doubao')

  const streamResponse = await fetch(`${api.url}/api/v1/dsh/events`)
  assert.equal(streamResponse.status, 200)
  const reader = streamResponse.body.getReader()
  const first = await reader.read()
  assert.match(new TextDecoder().decode(first.value), /"type":"ready"/)
  await reader.cancel()

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  assert.equal(projects.status, 200)
  assert.equal(projects.body.projects.length, 2)
  const demo = projects.body.projects.find((project) => project.path === 'C:/repo/demo')
  assert.ok(demo, 'expected C:/repo/demo project')
  assert.equal(demo.title, 'demo')
  assert.equal(demo.sessions[0].sessionId, 'dbao-1')
  assert.equal(demo.sessions[0].title, 'Replay session')

  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.session.title, 'Replay session')
  assert.equal(detail.body.session.cwd, 'C:/repo/demo')
  assert.deepEqual(detail.body.items.map((item) => item.kind), [
    'user_message', 'assistant_message', 'assistant_message', 'tool_call',
  ])
  assert.equal(detail.body.items[0].text, 'Check tests')
  assert.equal(detail.body.items[1].thinking, 'Considering')
  assert.equal(detail.body.items[2].text, 'Replayed reply')
  assert.equal(detail.body.items[3].toolName, 'Read')
  assert.equal(detail.body.items[3].arguments, '{"path":"README.md"}')
  assert.equal(detail.body.items[3].status, 'completed')
  assert.equal(detail.body.items[3].resultText, 'ok')

  const afterSeq = detail.body.items[1].seq
  const incremental = await getJson(`${api.url}/api/v1/doubao/sessions/dbao-1?afterSeq=${afterSeq}`)
  assert.equal(incremental.body.items.length, 2)

  // In-place refinements must be re-sent by incremental polling even though the item keeps its
  // original display seq, and polling from the returned cursor must then stop resending them.
  const cursor = detail.body.session.cursor
  bridge.ingestUpdate('dbao-1', {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'a-replay',
    content: { type: 'text', text: '!' },
  })
  bridge.ingestUpdate('dbao-1', {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-replay',
    status: 'failed',
    content: { type: 'text', text: 'boom' },
  })
  const refined = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1?afterSeq=${cursor}`)
  assert.equal(refined.body.items.length, 2)
  const refinedReply = refined.body.items.find((item) => item.text === 'Replayed reply!')
  const refinedTool = refined.body.items.find((item) => item.callId === 'call-replay')
  assert.ok(refinedReply, 'expected the streamed reply item to be re-sent')
  assert.equal(refinedTool.status, 'failed')
  assert.equal(refinedTool.resultText, 'boom')
  const settled = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1?afterSeq=${refined.body.session.cursor}`)
  assert.equal(settled.body.items.length, 0)

  const capabilities = await getJson(`${api.url}/api/v1/doubao/sessions/dbao-1/capabilities`)
  assert.deepEqual(capabilities.body.commands.map((command) => command.name), ['compact', 'review'])
  assert.equal(capabilities.body.commands[1].inputHint, '<path>')
  assert.deepEqual(
    capabilities.body.permissionCatalog.options.map((option) => option.value),
    ['default', 'auto', 'bypass_permissions'],
    'plan is exposed through planMode, not the permission preset list',
  )
  assert.equal(capabilities.body.permissionCatalog.currentValue, 'default')
  assert.equal(capabilities.body.planMode.available, true)

  const fullAccess = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/mode`, {
    permissionPreset: 'danger-full-access',
  })
  assert.equal(fullAccess.status, 200)
  assert.equal(fullAccess.body.permissionPreset, 'bypass_permissions')
  const afterFullAccess = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(afterFullAccess.body.session.permissionPreset, 'bypass_permissions')

  const plan = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/mode`, { planMode: true })
  assert.equal(plan.status, 200)
  assert.equal(plan.body.planMode.active, true)
  assert.equal(plan.body.permissionPreset, 'bypass_permissions')

  const planOff = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/mode`, { planMode: false })
  assert.equal(planOff.status, 200)
  assert.equal(planOff.body.planMode.active, false)
  assert.equal(planOff.body.permissionPreset, 'bypass_permissions', 'leaving plan restores the previous preset')

  const invalid = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/mode`, {
    permissionPreset: 'nonexistent-mode',
  })
  assert.equal(invalid.status, 400)
  assert.match(invalid.body.error, /not available/)
})

test('creates sessions, streams prompts, queues follow-ups and runs slash commands', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)

  const created = await postJson(`${api.url}/api/v1/doubao/sessions`, { cwd: 'C:/repo/new' })
  assert.equal(created.status, 201)
  assert.equal(created.body.sessionId, 'dbao-3')

  const first = await startPrompt(api, 'dbao-3', { text: 'hello' })
  assert.equal(first.status, 200)
  assert.equal(first.body.queued, true)
  assert.equal(first.body.stopReason, 'end_turn')

  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-3`)
  assert.equal(detail.body.session.cwd, 'C:/repo/new')
  assert.equal(detail.body.session.running, false)
  const thinking = detail.body.items.find((item) => item.thinking === 'Thinking...')
  assert.ok(thinking, 'expected a thinking item')
  const reply = detail.body.items.find((item) => item.kind === 'assistant_message' && item.text === 'Hello world')
  assert.ok(reply, 'expected streamed assistant text to be concatenated')

  const steer = await startPrompt(api, 'dbao-3', { text: 'again', mode: 'steer' })
  assert.equal(steer.status, 200)
  assert.equal(steer.body.queued, true)
  assert.equal(steer.body.stopReason, 'end_turn')
  const afterSteer = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-3`)
  const replies = afterSteer.body.items.filter((item) => item.kind === 'assistant_message' && item.text === 'Hello world')
  assert.equal(replies.length, 2, 'steer is queued as a new turn on Doubao')

  const command = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-3/command`, { line: 'review src' })
  assert.equal(command.status, 200)
  assert.equal(command.body.executed, true)
  assert.equal(command.body.commandName, 'review')
  assert.equal(command.body.result.kind, 'success')

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  const newProject = projects.body.projects.find((project) => project.path === 'C:/repo/new')
  assert.ok(newProject, 'expected the new session project')
  assert.equal(newProject.sessions[0].sessionId, 'dbao-3')
})

test('maps session/request_permission approvals to the approval endpoint', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)
  const events = []
  bridge.onSseEvent((event) => events.push(event))

  const pending = startPrompt(api, 'dbao-1', { text: 'needs permission' })
  const detail = await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
    return result.body.pendingApprovals.length === 1 ? result.body : null
  })
  const approval = detail.pendingApprovals[0]
  assert.match(approval.id, /^perm-/)
  assert.equal(approval.toolName, 'Bash')
  assert.equal(JSON.parse(approval.arguments).command, 'rm -rf tmp')
  assert.ok(events.some((event) => event.type === 'approval' && event.approvalId === approval.id))

  const decided = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/approval`, {
    approvalId: approval.id,
    decision: 'allowed-always',
  })
  assert.equal(decided.status, 200)
  assert.equal(decided.body.decided, true)

  const promptResult = await pending
  assert.equal(promptResult.status, 200)
  assert.equal(promptResult.body.stopReason, 'end_turn')

  const afterApproval = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(afterApproval.body.pendingApprovals.length, 0)
  const toolCall = afterApproval.body.items.find((item) => item.kind === 'tool_call' && item.toolName === 'Bash')
  assert.equal(toolCall.status, 'completed')
  assert.equal(toolCall.resultText, 'decision allow-always')
  assert.ok(afterApproval.body.items.some((item) => item.text === 'Approved via allow-always'))

  const rejectedPrompt = startPrompt(api, 'dbao-1', { text: 'permission deny' })
  const secondApproval = await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
    return result.body.pendingApprovals[0] ?? null
  })
  const denied = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/approval`, {
    approvalId: secondApproval.id,
    decision: 'rejected',
  })
  assert.equal(denied.body.decided, true)
  const deniedResult = await rejectedPrompt
  assert.equal(deniedResult.body.stopReason, 'cancelled')
  const afterDeny = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  const deniedCall = [...afterDeny.body.items].reverse().find((item) => item.kind === 'tool_call' && item.toolName === 'Bash')
  assert.equal(deniedCall.status, 'failed')
  assert.equal(deniedCall.isError, true)
  assert.ok(afterDeny.body.items.some((item) => item.text === 'Permission cancelled'))
})

test('answers elicitation/create questions through the question endpoint', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)

  const pending = startPrompt(api, 'dbao-1', { text: 'ask a question' })
  const question = await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
    return result.body.pendingQuestions[0] ?? null
  })
  assert.match(question.callId, /^elicit-/)
  assert.equal(question.questions.length, 2)
  assert.equal(question.questions[0].id, 'target')
  assert.deepEqual(question.questions[0].options.map((option) => option.label), ['prod', 'staging'])
  assert.equal(question.questions[1].id, 'confirm')

  const answered = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/question`, {
    callId: question.callId,
    answers: [{ selected: ['staging'] }, { selected: ['Yes'] }],
  })
  assert.equal(answered.status, 200)
  assert.equal(answered.body.answered, true)

  const result = await pending
  assert.equal(result.body.stopReason, 'end_turn')
  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(detail.body.pendingQuestions.length, 0)
  const reply = detail.body.items.find((item) => item.kind === 'assistant_message' && item.text.startsWith('Answered:'))
  assert.ok(reply, 'expected the answer to be echoed')
  assert.match(reply.text, /"target":"staging"/)
  assert.match(reply.text, /"confirm":true/)
})

test('cancels running turns and resolves pending approvals as cancelled', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)

  const slow = startPrompt(api, 'dbao-1', { text: 'slow turn' })
  await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
    return result.body.session.running
  })
  const cancelled = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/cancel`, {})
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.cancelled, true)
  const slowResult = await slow
  assert.equal(slowResult.body.stopReason, 'cancelled')
  const afterCancel = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(afterCancel.body.session.running, false)

  const pendingPermission = startPrompt(api, 'dbao-1', { text: 'permission while cancelling' })
  await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
    return result.body.pendingApprovals.length === 1
  })
  const cancelAgain = await postJson(`${api.url}/api/v1/doubao/sessions/dbao-1/cancel`, {})
  assert.equal(cancelAgain.body.cancelled, true)
  const permissionResult = await pendingPermission
  assert.equal(permissionResult.body.stopReason, 'cancelled')
  const after = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-1`)
  assert.equal(after.body.pendingApprovals.length, 0)
})

test('reports a crashed ACP runtime as an error result and recovers on the next turn', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge)

  const loaded = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-2`)
  assert.equal(loaded.status, 200)
  assert.equal(loaded.body.session.title, 'Second session')

  const crashed = await startPrompt(api, 'dbao-2', { text: 'crash now' })
  assert.equal(crashed.status, 200)
  assert.equal(crashed.body.stopReason, 'error')
  assert.match(crashed.body.error, /exited/i)

  const recovered = await startPrompt(api, 'dbao-2', { text: 'hello again' })
  assert.equal(recovered.status, 200)
  assert.equal(recovered.body.stopReason, 'end_turn')
  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/dbao-2`)
  assert.ok(detail.body.items.some((item) => item.kind === 'assistant_message' && item.text === 'Hello world'))
})

test('falls back to the local session index when ACP session/list is unsupported', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-bridge-'))
  const indexPath = path.join(dir, 'sessions.json')
  fs.writeFileSync(indexPath, JSON.stringify({
    version: 1,
    sessions: [{
      sessionId: 'cached-1',
      cwd: 'C:/repo/cached',
      title: 'Cached session',
      createdAt: 1700000000000,
      updatedAt: 1700000009000,
    }],
  }))
  const { bridge } = createBridge(t, {
    dir,
    overrides: { env: { ...process.env, FAKE_LIST_UNSUPPORTED: '1' }, sessionIndexPath: indexPath },
  })
  const api = await createApi(t, bridge)

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  assert.equal(projects.status, 200)
  assert.equal(projects.body.projects.length, 1)
  assert.equal(projects.body.projects[0].path, 'C:/repo/cached')
  assert.equal(projects.body.projects[0].sessions[0].sessionId, 'cached-1')
  assert.match(bridge.lastListError, /not supported/)
})

test('enforces the bridge bearer token', async (t) => {
  const { bridge } = createBridge(t)
  const api = await createApi(t, bridge, { token: 'bridge-secret' })

  const unauthorized = await fetch(`${api.url}/api/v1/doubao/projects`)
  assert.equal(unauthorized.status, 401)

  const authorized = await fetch(`${api.url}/api/v1/doubao/projects`, {
    headers: { Authorization: 'Bearer bridge-secret' },
  })
  assert.equal(authorized.status, 200)
})

test('resolves Windows npm .cmd shims to their Node entry point', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-shim-'))
  try {
    const binDir = path.join(dir, 'node_modules', '.bin')
    const scriptDir = path.join(dir, 'node_modules', '@bytedance', 'doubao-cli', 'scripts')
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(scriptDir, { recursive: true })
    const scriptPath = path.join(scriptDir, 'run.cjs')
    fs.writeFileSync(scriptPath, '// fake cli\n')
    fs.writeFileSync(
      path.join(binDir, 'doubao.cmd'),
      '@ECHO off\r\nGOTO start\r\n:start\r\n"%_prog%"  "%dp0%\\..\\@bytedance\\doubao-cli\\scripts\\run.cjs" %*\r\n',
    )
    const spec = resolveCommand('doubao', ['acp', 'serve'], {
      env: { PATH: binDir },
      platform: 'win32',
    })
    assert.equal(spec.command, process.execPath)
    assert.equal(spec.args[0], scriptPath)
    assert.deepEqual(spec.args.slice(1), ['acp', 'serve'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('names non-project scratch sessions from the conversation instead of temp paths', async (t) => {
  const { bridge } = createBridge(t, {
    overrides: { env: { ...process.env, FAKE_ACP_SCRATCH: '1' } },
  })
  const api = await createApi(t, bridge)

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  assert.equal(projects.status, 200)
  const scratch = projects.body.projects.find((project) => project.path === 'C:/Users/test/AppData/Local/Temp/doubao-probe-abc123')
  assert.ok(scratch, 'expected the temp scratch project')
  assert.equal(scratch.title, '检查临时目录脚本')
  assert.equal(scratch.sessions[0].title, '检查临时目录脚本')
})

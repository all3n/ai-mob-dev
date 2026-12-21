import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DoubaoMobBridge } from '../src/bridge.js'
import { createDoubaoMobHttpServer } from '../src/server.js'

const fakeLiveScript = fileURLToPath(new URL('./fake-acp-live.mjs', import.meta.url))
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/live-acp-2.41.1.json', import.meta.url), 'utf8'))
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const LIVE_UPDATED_AT = Date.parse(fixture.sessionListAfter.sessions[0].updatedAt)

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

async function createApi(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-live-'))
  const bridge = new DoubaoMobBridge({
    command: process.execPath,
    args: [fakeLiveScript],
    sessionIndexPath: path.join(dir, 'sessions.json'),
    cwd: dir,
    idleMs: 0,
    permissionTimeoutMs: 0,
    requestTimeoutMs: 5000,
  })
  t.after(async () => {
    await bridge.close()
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  })
  const api = await listen(createDoubaoMobHttpServer(bridge))
  t.after(() => api.close())
  return { api, bridge }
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

test('parses real session/list ISO timestamps and replays session/load history', async (t) => {
  const { api } = await createApi(t)

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  assert.equal(projects.status, 200)
  assert.equal(projects.body.projects.length, 1)
  const project = projects.body.projects[0]
  assert.equal(project.path, 'C:\\work\\demo')
  assert.equal(project.title, 'demo')
  const listed = project.sessions[0]
  assert.equal(listed.sessionId, 'live-session-1')
  assert.equal(listed.title, '创建并读取probe.txt文件')
  assert.equal(listed.updatedAt, LIVE_UPDATED_AT, 'ISO updatedAt must become epoch milliseconds')
  assert.equal(listed.createdAt, LIVE_UPDATED_AT, 'createdAt falls back to updatedAt instead of now')

  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.session.title, '创建并读取probe.txt文件')
  assert.equal(detail.body.session.cwd, 'C:\\work\\demo')
  assert.equal(detail.body.session.permissionPreset, 'default')
  assert.equal(detail.body.session.planMode.available, true)
  assert.equal(detail.body.session.planMode.active, false)
  assert.equal(detail.body.activeStream, null)

  assert.deepEqual(detail.body.items.map((item) => item.kind), [
    'user_message',
    'tool_call',
    'assistant_message',
    'tool_call',
    'assistant_message',
  ])
  assert.match(detail.body.items[0].text, /请在当前目录创建文件 probe\.txt/)
  assert.equal(detail.body.items[1].toolName, 'Write')
  assert.equal(detail.body.items[1].status, 'completed')
  assert.match(detail.body.items[1].arguments, /"file_path":"C:\\\\work\\\\demo\\\\probe\.txt"/)
  assert.match(detail.body.items[2].thinking, /Write file/)
  assert.equal(detail.body.items[3].toolName, '读取文件内容')
  assert.equal(detail.body.items[3].resultText, 'hello')
  assert.equal(detail.body.items[4].text, '我在当前项目目录下创建了 probe.txt，内容为 hello，读回校验确认内容一致。')

  const capabilities = await getJson(`${api.url}/api/v1/doubao/sessions/live-session-1/capabilities`)
  assert.equal(capabilities.status, 200)
  assert.deepEqual(
    capabilities.body.permissionCatalog.options.map((option) => option.value),
    ['default', 'auto', 'bypass_permissions'],
  )
  assert.equal(capabilities.body.permissionCatalog.currentValue, 'default')
  assert.equal(capabilities.body.planMode.available, true)
  assert.deepEqual(capabilities.body.commands.map((command) => command.name), ['init', 'review', 'compact', 'reverse-engineer-anything'])
  assert.equal(capabilities.body.commands[1].inputHint, 'merge_request_url_or_number')
})

test('switches real modes and keeps plan orthogonal to the permission preset', async (t) => {
  const { api } = await createApi(t)

  const loaded = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  assert.equal(loaded.status, 200)

  const auto = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/mode`, { permissionPreset: 'auto' })
  assert.equal(auto.status, 200)
  assert.equal(auto.body.permissionPreset, 'auto')
  assert.equal(auto.body.planMode.active, false)

  const planOn = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/mode`, { planMode: true })
  assert.equal(planOn.status, 200)
  assert.equal(planOn.body.planMode.active, true)
  assert.equal(planOn.body.permissionPreset, 'auto', 'plan keeps reporting the previous permission preset')

  const duringPlan = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  assert.equal(duringPlan.body.session.planMode.active, true)
  assert.equal(duringPlan.body.session.permissionPreset, 'auto')

  const planOff = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/mode`, { planMode: false })
  assert.equal(planOff.status, 200)
  assert.equal(planOff.body.planMode.active, false)
  assert.equal(planOff.body.permissionPreset, 'auto', 'leaving plan restores the previous mode')

  const capabilities = await getJson(`${api.url}/api/v1/doubao/sessions/live-session-1/capabilities`)
  assert.equal(capabilities.body.permissionCatalog.currentValue, 'auto')

  const invalid = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/mode`, { permissionPreset: 'nope' })
  assert.equal(invalid.status, 400)
})

test('creates a session from the real session/new shape and streams prompts into timeline items', async (t) => {
  const { api } = await createApi(t)

  const created = await postJson(`${api.url}/api/v1/doubao/sessions`, { cwd: 'C:\\work\\new' })
  assert.equal(created.status, 201)
  assert.equal(created.body.sessionId, 'live-session-new')

  const fresh = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-new`)
  assert.equal(fresh.status, 200)
  assert.equal(fresh.body.session.permissionPreset, 'default')
  assert.equal(fresh.body.session.planMode.available, true)
  assert.deepEqual(fresh.body.items, [])

  const prompted = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-new/prompt`, { text: '你好' })
  assert.equal(prompted.status, 200)
  assert.equal(prompted.body.stopReason, 'end_turn')

  const detail = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-new`)
  const kinds = detail.body.items.map((item) => item.kind)
  assert.deepEqual(kinds, ['user_message', 'assistant_message', 'assistant_message'])
  assert.equal(detail.body.items[0].text, '你好', 'the live prompt must be recorded as a user item')
  assert.equal(detail.body.items[1].thinking, '思考中')
  assert.equal(detail.body.items[2].text, '你好，这是回复')
  assert.equal(detail.body.activeStream, null, 'streaming is served through timeline items only')

  const projects = await getJson(`${api.url}/api/v1/doubao/projects`)
  const newProject = projects.body.projects.find((entry) => entry.path === 'C:\\work\\new')
  assert.ok(newProject, 'new session is grouped under its cwd')
  assert.equal(newProject.sessions[0].sessionId, 'live-session-new')
  assert.ok(Number.isFinite(newProject.sessions[0].updatedAt))
  assert.ok(newProject.sessions[0].updatedAt > 0)
})

test('keeps a running prompt visible with no duplicate activeStream and cancels with real stopReason', async (t) => {
  const { api } = await createApi(t)

  const pending = postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/prompt`, { text: 'slow turn' })
  const running = await waitFor(async () => {
    const detail = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
    return detail.body.session.running ? detail.body : null
  })
  assert.equal(running.activeStream, null)
  const userItem = running.items.find((item) => item.kind === 'user_message' && item.text === 'slow turn')
  assert.ok(userItem, 'queued prompt is recorded once it actually starts')

  const cancelled = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/cancel`, {})
  assert.equal(cancelled.status, 200)
  const result = await pending
  assert.equal(result.status, 200)
  assert.equal(result.body.stopReason, 'cancelled')
  const after = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  assert.equal(after.body.session.running, false)
})

test('maps real allow_once/reject_once permission requests to the approval endpoint', async (t) => {
  const { api } = await createApi(t)

  const pending = postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/prompt`, { text: 'probe file' })
  const detail = await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
    return result.body.pendingApprovals.length === 1 ? result.body : null
  })
  const approval = detail.pendingApprovals[0]
  assert.match(approval.id, /^perm-/)
  assert.equal(approval.toolName, 'Write')
  assert.equal(JSON.parse(approval.arguments).file_path, 'C:\\work\\demo\\probe.txt')

  const decided = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/approval`, {
    approvalId: approval.id,
    decision: 'allowed-once',
  })
  assert.equal(decided.status, 200)
  assert.equal(decided.body.decided, true)

  const result = await pending
  assert.equal(result.status, 200)
  assert.equal(result.body.stopReason, 'end_turn')

  const after = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  assert.equal(after.body.pendingApprovals.length, 0)
  const writes = after.body.items.filter((item) => item.kind === 'tool_call' && item.toolName === 'Write')
  assert.ok(writes.length >= 1)
  assert.equal(writes.at(-1).status, 'completed')
  assert.ok(after.body.items.some((item) => item.kind === 'assistant_message' && item.text.includes('创建了 probe.txt')))
  assert.equal(after.body.activeStream, null)
})

test('rejecting the real permission prompt cancels the turn and marks the tool failed', async (t) => {
  const { api } = await createApi(t)

  const pending = postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/prompt`, { text: 'probe file again' })
  const detail = await waitFor(async () => {
    const result = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
    return result.body.pendingApprovals[0] ? result.body : null
  })
  const denied = await postJson(`${api.url}/api/v1/doubao/sessions/live-session-1/approval`, {
    approvalId: detail.pendingApprovals[0].id,
    decision: 'rejected',
  })
  assert.equal(denied.status, 200)
  assert.equal(denied.body.decided, true)

  const result = await pending
  assert.equal(result.status, 200)
  assert.equal(result.body.stopReason, 'cancelled')

  const after = await getJson(`${api.url}/api/v1/dsh/sessions/live-session-1`)
  const failedWrite = after.body.items.find((item) => item.kind === 'tool_call' && item.toolName === 'Write' && item.status === 'failed')
  assert.ok(failedWrite, 'rejected tool call is marked failed')
  assert.equal(failedWrite.isError, true)
  assert.ok(after.body.items.some((item) => item.kind === 'assistant_message' && item.text === 'Permission rejected'))
  assert.equal(after.body.pendingApprovals.length, 0)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { WorkBuddyMobBridge } from '../src/bridge.js'
import { createWorkBuddyMobHttpServer } from '../src/server.js'

function sse(messages) {
  return messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join('')
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function wrap(payload) {
  return { data: payload }
}

function createMockCodeBuddy({ coldSession = false, ephemeralSession = false } = {}) {
  const calls = []
  const ephemeralReplayEvents = [
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's3',
        update: { sessionUpdate: 'user_message_chunk', messageId: 'u-eph', content: { type: 'text', text: '分析安装包完整性' } },
      },
    },
  ]
  const coldReplayEvents = [
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's2',
        update: { sessionUpdate: 'user_message_chunk', messageId: 'u-cold', content: { type: 'text', text: 'Cold session' } },
      },
    },
  ]
  const replayEvents = [
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'Check tests' } },
      },
    },
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'Running' } },
      },
    },
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'Bash',
          input: { command: 'go test ./...' },
        },
      },
    },
    {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'interruption_request',
          interruptionId: 'int-1',
          toolCallId: 'call-1',
          reason: 'Run go test',
          toolName: 'Bash',
          options: ['allow', 'deny'],
          toolInput: { command: 'go test ./...' },
        },
      },
    },
  ]

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let body = {}
    if (req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    }
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body })

    if (url.pathname === '/api/v1/sessions' && req.method === 'GET') {
      const sessions = [{
        id: 's1',
        name: 'Bridge tests',
        cwd: 'C:/repo/ai-mob-dev',
        createdAt: 1700000000000,
        updatedAt: 1700000005000,
        messageCount: 4,
        isCurrent: false,
      }]
      if (coldSession) {
        sessions.push({
          id: 's2',
          name: 'Cold project',
          cwd: 'C:/repo/other',
          createdAt: 1700000001000,
          updatedAt: 1700000006000,
          messageCount: 1,
          isCurrent: false,
        })
      }
      if (ephemeralSession) {
        sessions.push({
          id: 's3',
          name: 'New Session',
          cwd: 'C:/Users/test/WorkBuddy/2026-12-21-01-48-32',
          createdAt: 1700000002000,
          updatedAt: 1700000007000,
          messageCount: 1,
          isCurrent: false,
        })
      }
      json(res, 200, wrap({ sessions }))
      return
    }
    if (url.pathname === '/api/v1/sessions/s1/replay' && req.method === 'GET') {
      json(res, 200, wrap({ sessionId: 's1', cwd: 'C:/repo/ai-mob-dev', events: replayEvents }))
      return
    }
    if (coldSession && url.pathname === '/api/v1/sessions/s2/replay' && req.method === 'GET') {
      if (url.searchParams.get('cwd') !== 'C:/repo/other') {
        json(res, 404, { error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' } })
        return
      }
      json(res, 200, wrap({ sessionId: 's2', cwd: 'C:/repo/other', events: coldReplayEvents }))
      return
    }
    if (ephemeralSession && url.pathname === '/api/v1/sessions/s3/replay' && req.method === 'GET') {
      json(res, 200, wrap({
        sessionId: 's3',
        cwd: 'C:/Users/test/WorkBuddy/2026-12-21-01-48-32',
        events: ephemeralReplayEvents,
      }))
      return
    }
    if (url.pathname === '/api/v1/jobs' && req.method === 'GET') {
      json(res, 200, wrap({
        jobs: [{
          id: 'j1',
          sessionId: 's1',
          state: 'working',
          status: 'busy',
          cwd: 'C:/repo/ai-mob-dev',
          startedAt: 1700000000000,
          updatedAt: 1700000005000,
        }],
      }))
      return
    }
    if (url.pathname === '/api/v1/acp/connect' && req.method === 'POST') {
      json(res, 200, wrap({ connectionId: 'conn-1', sessionToken: 'token-1' }))
      return
    }
    if (url.pathname === '/api/v1/acp' && req.method === 'POST') {
      const id = body.id
      const notifications = []
      if (body.method === 'session/prompt') {
        notifications.push({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: body.params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', messageId: 'a2', content: { type: 'text', text: ' Done' } },
          },
        })
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(sse([
        ...notifications,
        { jsonrpc: '2.0', id, result: body.method === 'session/new' ? { sessionId: 's-new' } : {} },
      ]))
      return
    }
    if (url.pathname === '/api/v1/sessions/s1/reply' && req.method === 'POST') {
      json(res, 200, wrap({ delivered: true }))
      return
    }
    json(res, 404, wrap({ error: { code: 'NOT_FOUND', message: `unexpected ${req.method} ${url.pathname}` } }))
  })

  return { server, calls }
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

test('WorkBuddy bridge maps projects, timeline, approvals and prompts to the DSH DTOs', async (t) => {
  const mock = createMockCodeBuddy()
  const cliUrl = await listen(mock.server)
  t.after(() => mock.server.close())

  const bridge = new WorkBuddyMobBridge({ baseUrl: cliUrl })
  const api = createWorkBuddyMobHttpServer(bridge)
  const apiUrl = await listen(api)
  t.after(() => api.close())
  t.after(() => bridge.close())

  const health = await fetch(`${apiUrl}/api/v1/workbuddy/healthz`).then((r) => r.json())
  assert.equal(health.service, 'aidevmob-workbuddy-bridge')

  const projects = await fetch(`${apiUrl}/api/v1/workbuddy/projects`).then((r) => r.json())
  assert.equal(projects.projects.length, 1)
  assert.equal(projects.projects[0].id, 'C:/repo/ai-mob-dev')
  assert.equal(projects.projects[0].sessions[0].sessionId, 's1')
  assert.equal(projects.projects[0].sessions[0].running, true)
  assert.equal(projects.projects[0].sessions[0].pendingApprovalCount, 1)

  const detail = await fetch(`${apiUrl}/api/v1/dsh/sessions/s1`).then((r) => r.json())
  assert.equal(detail.session.title, 'Bridge tests')
  assert.equal(detail.session.running, true)
  assert.deepEqual(detail.items.map((item) => item.kind), [
    'user_message', 'assistant_message', 'tool_call',
  ])
  assert.equal(detail.items[0].text, 'Check tests')
  assert.equal(detail.items[1].text, 'Running')
  assert.equal(detail.items[2].toolName, 'Bash')
  assert.equal(detail.pendingApprovals[0].id, 'int-1')
  assert.equal(detail.pendingApprovals[0].arguments, JSON.stringify({ command: 'go test ./...' }))

  const afterSeq = detail.items[1].seq
  const incremental = await fetch(`${apiUrl}/api/v1/workbuddy/sessions/s1?afterSeq=${afterSeq}`).then((r) => r.json())
  assert.equal(incremental.items.length, 1)
  assert.equal(incremental.items[0].kind, 'tool_call')

  const prompt = await fetch(`${apiUrl}/api/v1/workbuddy/sessions/s1/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'continue', mode: 'queue' }),
  }).then((r) => r.json())
  assert.equal(prompt.queued, true)

  const streamed = await fetch(`${apiUrl}/api/v1/workbuddy/sessions/s1`).then((r) => r.json())
  assert.ok(streamed.items.some((item) => item.text === ' Done'))

  // In-place refinements (streaming chunks and tool status updates) keep their original display
  // seq but must still be returned by incremental polling after the previous cursor.
  const cursor = streamed.session.cursor
  bridge.ingestUpdate('s1', {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'a1',
    content: { type: 'text', text: ' again' },
  })
  bridge.ingestUpdate('s1', {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'completed',
    content: { type: 'text', text: 'all green' },
  })
  const refined = await fetch(`${apiUrl}/api/v1/dsh/sessions/s1?afterSeq=${cursor}`).then((r) => r.json())
  const refinedIds = refined.items.map((item) => `${item.kind}:${item.callId}`).sort()
  assert.deepEqual(refinedIds, ['assistant_message:a1', 'tool_call:call-1'])
  assert.equal(refined.items.find((item) => item.callId === 'a1').text, 'Running again')
  assert.equal(refined.items.find((item) => item.callId === 'call-1').status, 'completed')

  const approval = await fetch(`${apiUrl}/api/v1/workbuddy/sessions/s1/approval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approvalId: 'int-1', decision: 'allowed-once' }),
  }).then((r) => r.json())
  assert.equal(approval.decided, true)

  const resolvedCall = mock.calls.find((call) => call.body?.method === '_codebuddy.ai/resolveInterruption')
  assert.ok(resolvedCall, 'expected an ACP resolveInterruption call')
  assert.equal(resolvedCall.body.params.toolCallId, 'call-1')
  assert.equal(resolvedCall.body.params.decision, 'allow')

  const afterApproval = await fetch(`${apiUrl}/api/v1/workbuddy/sessions/s1`).then((r) => r.json())
  assert.equal(afterApproval.pendingApprovals.length, 0)

  // Detail polling reuses the replayed history instead of downloading it again per poll.
  const replayCallsBefore = mock.calls.filter((call) => call.path === '/api/v1/sessions/s1/replay').length
  for (let i = 0; i < 3; i += 1) {
    await fetch(`${apiUrl}/api/v1/dsh/sessions/s1`).then((r) => r.json())
  }
  const replayCallsAfter = mock.calls.filter((call) => call.path === '/api/v1/sessions/s1/replay').length
  assert.equal(replayCallsAfter, replayCallsBefore)
})

test('WorkBuddy bridge replays sessions outside the CLI cwd by passing their project cwd', async (t) => {
  const mock = createMockCodeBuddy({ coldSession: true })
  const cliUrl = await listen(mock.server)
  t.after(() => mock.server.close())

  const bridge = new WorkBuddyMobBridge({ baseUrl: cliUrl })
  const api = createWorkBuddyMobHttpServer(bridge)
  const apiUrl = await listen(api)
  t.after(() => api.close())
  t.after(() => bridge.close())

  // Opening a session directly (before the project list is fetched) must still resolve its cwd.
  const detailResponse = await fetch(`${apiUrl}/api/v1/dsh/sessions/s2`)
  assert.equal(detailResponse.status, 200)
  const detail = await detailResponse.json()
  assert.equal(detail.session.cwd, 'C:/repo/other')
  assert.deepEqual(detail.items.map((item) => item.text), ['Cold session'])

  const projects = await fetch(`${apiUrl}/api/v1/workbuddy/projects`).then((r) => r.json())
  assert.equal(projects.projects.length, 2)
  const coldProject = projects.projects.find((project) => project.path === 'C:/repo/other')
  assert.ok(coldProject, 'expected the cold project to be listed')
  assert.equal(coldProject.sessions[0].sessionId, 's2')

  const replayCalls = mock.calls.filter((call) => call.path === '/api/v1/sessions/s2/replay')
  assert.ok(replayCalls.length > 0, 'expected replay calls for s2')
  assert.ok(replayCalls.every((call) => call.query?.cwd === 'C:/repo/other'))
})

test('WorkBuddy bridge names scratch-folder projects and sessions from their conversation', async (t) => {
  const mock = createMockCodeBuddy({ ephemeralSession: true })
  const cliUrl = await listen(mock.server)
  t.after(() => mock.server.close())

  const bridge = new WorkBuddyMobBridge({ baseUrl: cliUrl })
  const api = createWorkBuddyMobHttpServer(bridge)
  const apiUrl = await listen(api)
  t.after(() => api.close())
  t.after(() => bridge.close())

  const projects = await fetch(`${apiUrl}/api/v1/workbuddy/projects`).then((r) => r.json())
  const scratch = projects.projects.find((project) => project.path === 'C:/Users/test/WorkBuddy/2026-12-21-01-48-32')
  assert.ok(scratch, 'expected the timestamp scratch workspace')
  assert.equal(scratch.title, '分析安装包完整性')
  assert.equal(scratch.sessions[0].title, '分析安装包完整性')
  assert.equal(scratch.path, 'C:/Users/test/WorkBuddy/2026-12-21-01-48-32')
})

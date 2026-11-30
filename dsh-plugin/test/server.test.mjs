import test from 'node:test'
import assert from 'node:assert/strict'
import { DshMobBridge } from '../src/bridge.js'
import { createDshMobHttpServer } from '../src/server.js'

function createMockDshContext() {
  const listeners = new Map()
  const sessionsMap = new Map()
  const agentsMap = new Map()
  const workspacesMap = new Map()

  const s1Events = [
    {
      seq: 0,
      time: 1700000001000,
      type: 'turn/start',
      data: { turn: 1 },
    },
    {
      seq: 1,
      time: 1700000002000,
      type: 'user/message',
      data: {
        id: 'm1',
        role: 'user',
        content: [{ type: 'text', text: 'Help me fix the Android tunnel bug' }],
        source: { kind: 'user' },
      },
    },
    {
      seq: 2,
      time: 1700000003000,
      type: 'session/title',
      data: { title: 'Fix Android Tunnel Bug', messageSeqs: [1], source: { kind: 'fallback' } },
    },
    {
      seq: 3,
      time: 1700000004000,
      type: 'tool/call',
      data: {
        turn: 1,
        step: 1,
        callId: 'call-1',
        name: 'bash',
        arguments: JSON.stringify({ command: './gradlew test' }),
      },
    },
    {
      seq: 4,
      time: 1700000005000,
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: {
          callId: 'call-1',
          content: [{ type: 'text', text: 'BUILD SUCCESSFUL in 2s' }],
          isError: false,
        },
      },
    },
    {
      seq: 5,
      time: 1700000006000,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Checking the Gradle test output first.' },
            { type: 'text', text: 'The tunnel tests are now passing!' },
          ],
        },
        stream: [],
      },
    },
    {
      seq: 6,
      time: 1700000007000,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    },
  ]

  const session1 = {
    id: 'session-1',
    header: {
      id: 'session-1',
      createdAt: 1700000000000,
      cwd: '/Users/wanghuacheng/work/ai-mob-dev',
    },
    snapshotEvents: () => s1Events,
  }
  sessionsMap.set('session-1', session1)

  const agent1 = {
    id: 'session-1',
    session: session1,
    running: false,
    inbox: {
      nextStep: [],
      nextTurn: [],
    },
    prompts: [],
    steers: [],
    cancelled: false,
    followup(msg) {
      this.prompts.push(msg)
      s1Events.push({
        seq: s1Events.length,
        time: Date.now(),
        type: 'user/message',
        data: msg,
      })
    },
    steer(msg) {
      this.steers.push(msg)
    },
    cancel() {
      this.cancelled = true
      this.running = false
    },
  }
  agentsMap.set('session-1', agent1)

  const ws1 = {
    id: 'ws-ai-mob-dev',
    title: 'ai-mob-dev',
    path: '/Users/wanghuacheng/work/ai-mob-dev',
    sessionIds: ['session-1'],
    async attachSession(sid) {
      if (!this.sessionIds.includes(sid)) this.sessionIds.push(sid)
    },
  }
  workspacesMap.set('ws-ai-mob-dev', ws1)

  const ctx = {
    sessions: {
      get: (id) => sessionsMap.get(id),
      list: () => Array.from(sessionsMap.values()),
    },
    agents: {
      get: (id) => agentsMap.get(id),
      async create({ sessionId, meta }) {
        const s = {
          id: sessionId,
          header: { id: sessionId, createdAt: Date.now(), cwd: meta?.cwd ?? '/tmp' },
          snapshotEvents: () => [],
        }
        sessionsMap.set(sessionId, s)
        const a = {
          id: sessionId,
          session: s,
          running: false,
          inbox: { nextStep: [], nextTurn: [] },
          followup() {},
          steer() {},
          cancel() {},
        }
        agentsMap.set(sessionId, a)
        return { agent: a }
      },
    },
    workspaceRegistry: {
      archivedSessionIds: [],
      list: () => Array.from(workspacesMap.values()),
      get: (id) => workspacesMap.get(id),
    },
    on(eventName, handler) {
      const list = listeners.get(eventName) ?? []
      list.push(handler)
      listeners.set(eventName, list)
    },
    triggerWaterfall(eventName, req, next) {
      const list = listeners.get(eventName) ?? []
      if (list.length === 0) return next ? next() : Promise.resolve('unavailable')
      return list[0](req, next)
    },
    get(key) {
      return this[key]
    },
  }

  return { ctx, agent1, session1 }
}

test('dsh-plugin HTTP server exposes projects, session progress, prompts, cancel, and approvals', async (t) => {
  const { ctx, agent1 } = createMockDshContext()
  const bridge = new DshMobBridge(ctx)
  const server = createDshMobHttpServer(bridge)

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  t.after(() => server.close())

  // 1. Healthz
  const healthRes = await fetch(`${baseUrl}/api/v1/dsh/healthz`)
  assert.equal(healthRes.status, 200)
  const health = await healthRes.json()
  assert.equal(health.status, 'ok')

  // 2. List projects
  const projectsRes = await fetch(`${baseUrl}/api/v1/dsh/projects`)
  assert.equal(projectsRes.status, 200)
  const { projects } = await projectsRes.json()
  assert.equal(projects.length, 1)
  assert.equal(projects[0].id, 'ws-ai-mob-dev')
  assert.equal(projects[0].title, 'ai-mob-dev')
  assert.equal(projects[0].sessions.length, 1)
  assert.equal(projects[0].sessions[0].sessionId, 'session-1')
  assert.equal(projects[0].sessions[0].title, 'Fix Android Tunnel Bug')
  assert.equal(projects[0].sessions[0].lastMessagePreview, 'The tunnel tests are now passing!')

  // 3. Get session detail
  const detailRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1`)
  assert.equal(detailRes.status, 200)
  const detail = await detailRes.json()
  assert.equal(detail.session.title, 'Fix Android Tunnel Bug')
  assert.equal(detail.items.length, 3)
  assert.equal(detail.items[0].kind, 'user_message')
  assert.equal(detail.items[1].kind, 'tool_call')
  assert.equal(detail.items[1].status, 'completed')
  assert.equal(detail.items[1].resultText, 'BUILD SUCCESSFUL in 2s')
  assert.equal(detail.items[2].kind, 'assistant_message')
  assert.equal(detail.items[2].thinking, 'Checking the Gradle test output first.')
  assert.equal(detail.items[2].text, 'The tunnel tests are now passing!')

  // 4. Send prompt (queue & steer)
  const promptRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Now build the release APK', mode: 'queue' }),
  })
  assert.equal(promptRes.status, 200)
  assert.equal(agent1.prompts.length, 1)

  const steerRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Skip lint first', mode: 'steer' }),
  })
  assert.equal(steerRes.status, 200)
  assert.equal(agent1.steers.length, 1)

  // 5. Approval interception & decision from mobile
  const approvalPromise = ctx.triggerWaterfall('approval/request', {
    agent: agent1,
    toolName: 'bash',
    callId: 'call-99',
    reason: 'Run ./gradlew assembleDebug outside sandbox',
  })

  const detailWithApproval = await (await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1`)).json()
  assert.equal(detailWithApproval.pendingApprovals.length, 1)
  const approvalId = detailWithApproval.pendingApprovals[0].id
  assert.equal(detailWithApproval.pendingApprovals[0].toolName, 'bash')

  const approveRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/approval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approvalId, decision: 'allowed-once' }),
  })
  assert.equal(approveRes.status, 200)
  const outcome = await approvalPromise
  assert.equal(outcome, 'allowed-once')

  // 6. Cancel session
  agent1.running = true
  const cancelRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/cancel`, {
    method: 'POST',
  })
  assert.equal(cancelRes.status, 200)
  assert.equal(agent1.cancelled, true)

  // 7. Create a new session in workspace
  const createRes = await fetch(`${baseUrl}/api/v1/dsh/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws-ai-mob-dev', prompt: 'Hello new session' }),
  })
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.ok(created.sessionId.startsWith('session-'))
})

function createCurrentHostContext() {
  const { ctx, agent1 } = createMockDshContext()
  const hooks = new Map()
  const cleanups = []
  ctx.on = (name, callback) => hooks.set(name, callback)
  ctx.effect = (effect) => cleanups.push(effect())
  return { ctx, agent1, emit: (name, ...args) => hooks.get(name)?.(...args), cleanups }
}

test('prompt admission passes the current host cancellation contract, including first prompts', async () => {
  const { ctx } = createCurrentHostContext()
  const received = []
  ctx.sessionController = {
    async prompt(request, signal) {
      signal.throwIfAborted()
      received.push(request)
    },
    async create() { return { sessionId: 'new-session' } },
  }
  const bridge = new DshMobBridge(ctx)
  await bridge.sendPrompt('session-1', { text: 'queued', mode: 'queue' })
  await bridge.sendPrompt('session-1', { text: 'steered', mode: 'steer' })
  await bridge.createSession({ prompt: 'first prompt' })
  assert.deepEqual(received.map(request => [request.sessionId, request.mode, request.content[0].text]), [
    ['session-1', 'queue', 'queued'], ['session-1', 'steer', 'steered'], ['new-session', 'queue', 'first prompt'],
  ])
})

test('live text and reasoning use host assistant frames and clear on settlement/disposal', async () => {
  const { ctx, agent1, emit } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  const frame = (value) => emit('agent/assistant-stream', { agent: agent1, frame: value })
  frame({ type: 'start', attemptId: 'a1', revision: 1 })
  frame({ type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: 10,
    chunk: { type: 'text-delta', index: 0, text: 'Hello' } })
  frame({ type: 'chunk', attemptId: 'a1', revision: 3, index: 1, time: 11,
    chunk: { type: 'reasoning-delta', index: 1, text: 'Thinking' } })
  let stream = (await bridge.getSessionDetail('session-1')).activeStream
  assert.equal(stream.text, 'Hello')
  assert.equal(stream.thinking, 'Thinking')
  frame({ type: 'chunk', attemptId: 'a1', revision: 3, index: 1, time: 11,
    chunk: { type: 'reasoning-delta', index: 1, text: 'Thinking' } })
  assert.equal((await bridge.getSessionDetail('session-1')).activeStream.thinking, 'Thinking')
  frame({ type: 'end', attemptId: 'a1', revision: 4, index: 2 })
  assert.equal((await bridge.getSessionDetail('session-1')).activeStream, null)
  frame({ type: 'start', attemptId: 'a2', revision: 5 })
  frame({ type: 'chunk', attemptId: 'a2', revision: 6, index: 0,
    chunk: { type: 'text-delta', index: 0, text: 'retry' } })
  emit('agent/disposed', { agent: agent1 })
  assert.equal((await bridge.getSessionDetail('session-1')).activeStream, null)
})

test('missing stream frames discard partial content instead of mixing attempts', async () => {
  const { ctx, agent1, emit } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  emit('agent/assistant-stream', { agent: agent1, frame: { type: 'start', attemptId: 'a1', revision: 1 } })
  emit('agent/assistant-stream', { agent: agent1, frame: {
    type: 'chunk', attemptId: 'a1', revision: 3, index: 1,
    chunk: { type: 'text-delta', text: 'missing prefix' },
  } })
  assert.equal((await bridge.getSessionDetail('session-1')).activeStream, null)
})

const questionBatch = [
  { id: 'mode', question: 'Mode?', options: [{ label: 'Safe' }, { label: 'Fast' }] },
  { id: 'targets', question: 'Targets?', multiSelect: true, options: [{ label: 'App' }, { label: 'Plugin' }] },
  { id: 'notes', question: 'Anything else?', detail: 'Add constraints.' },
]
const answerBatch = [
  { id: 'mode', selected: ['Safe'] },
  { id: 'targets', selected: ['App', 'Plugin'] },
  { id: 'notes', selected: [], custom: 'Keep compatibility' },
]

test('blocking questions expose the full batch and accept one validated structured answer', async () => {
  const { ctx, agent1, emit } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  const pending = emit('user-questions/request', {
    agent: agent1, wait: { callId: 'q1' }, questions: questionBatch,
  })
  const detail = await bridge.getSessionDetail('session-1')
  assert.deepEqual(detail.pendingQuestions[0].questions, questionBatch)
  await assert.rejects(bridge.answerQuestion('session-1', {
    callId: 'q1', answers: answerBatch.slice(0, 1),
  }), error => error.statusCode === 400)
  await assert.rejects(bridge.answerQuestion('session-1', {
    callId: 'q1', answers: [{ id: 'mode', selected: ['unoffered'] }, ...answerBatch.slice(1)],
  }), error => error.statusCode === 400)
  await bridge.answerQuestion('session-1', { callId: 'q1', answers: answerBatch })
  assert.deepEqual(await pending, { answers: answerBatch })
  assert.equal((await bridge.getSessionDetail('session-1')).pendingQuestions.length, 0)
  await assert.rejects(bridge.answerQuestion('session-1', { callId: 'q1', answers: answerBatch }),
    error => error.statusCode === 404)
})

test('questions abort cleanly and downstream answers settle the mobile card', async () => {
  const { ctx, agent1, emit } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  const controller = new AbortController()
  const pending = emit('user-questions/request', {
    agent: agent1, questions: questionBatch, signal: controller.signal,
  })
  const rejected = assert.rejects(pending, /cancelled/)
  controller.abort(new Error('cancelled'))
  await rejected
  assert.equal((await bridge.getSessionDetail('session-1')).pendingQuestions.length, 0)
  const downstream = emit('user-questions/request', { agent: agent1, questions: questionBatch },
    async () => ({ answers: answerBatch }))
  assert.deepEqual(await downstream, { answers: answerBatch })
  assert.equal((await bridge.getSessionDetail('session-1')).pendingQuestions.length, 0)
})

test('continued questions use the host service; stale calls never become steer prompts', async () => {
  const { ctx } = createCurrentHostContext()
  ctx.sessionProjections = { snapshot() { return { values: { userQuestions: { active: [
    { callId: 'continued', questions: questionBatch, state: 'continued' },
  ] } } } } }
  let received
  ctx.userQuestions = { answer(agent, callId, answer) { received = { callId, answer }; return true } }
  const bridge = new DshMobBridge(ctx)
  await bridge.answerQuestion('session-1', { callId: 'continued', answers: answerBatch })
  assert.deepEqual(received, { callId: 'continued', answer: { answers: answerBatch } })
  ctx.userQuestions.answer = () => false
  await assert.rejects(bridge.answerQuestion('session-1', { callId: 'continued', answers: answerBatch }),
    error => error.statusCode === 409)
  await assert.rejects(bridge.answerQuestion('session-1', { callId: 'stale', answers: answerBatch }),
    error => error.statusCode === 404)
})

test('approval-intent questions reject custom text and unoffered actions', async () => {
  const { ctx, agent1, emit } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  const question = { id: 'permission', question: 'Allow?', detail: 'Write /tmp/demo',
    options: [{ label: 'Allow' }, { label: 'Reject' }, { label: 'Bypass sandbox' }],
    intent: { kind: 'approval', approve: 'Allow', reject: 'Reject' } }
  const pending = emit('user-questions/request', { agent: agent1, questions: [question] })
  const callId = (await bridge.getSessionDetail('session-1')).pendingQuestions[0].callId
  await assert.rejects(bridge.answerQuestion('session-1', {
    callId, answers: [{ id: 'permission', selected: ['Allow'], custom: 'also everything else' }],
  }), error => error.statusCode === 400)
  await assert.rejects(bridge.answerQuestion('session-1', {
    callId, answers: [{ id: 'permission', selected: ['Bypass sandbox'] }],
  }), error => error.statusCode === 400)
  await bridge.answerQuestion('session-1', { callId, answers: [{ id: 'permission', selected: ['Reject'] }] })
  assert.equal((await pending).answers[0].selected[0], 'Reject')
})

test('plugin disposal rejects outstanding questions and clears transient state', async () => {
  const { ctx, agent1, emit, cleanups } = createCurrentHostContext()
  const bridge = new DshMobBridge(ctx)
  const pending = emit('user-questions/request', { agent: agent1, questions: questionBatch })
  const rejected = assert.rejects(pending, /disposed/)
  for (const cleanup of cleanups) cleanup?.()
  await rejected
  assert.equal(bridge.pendingQuestions.size, 0)
})

test('reads real agent.status, wakes cold continued-question agents, and maps RemoteError codes to HTTP statuses', async (t) => {
  const { ctx, agent1 } = createCurrentHostContext()
  const session1 = agent1.session
  const realShapeAgent = {
    id: 'session-1',
    session: session1,
    status: 'running',
    inbox: { nextStep: [], nextTurn: [] },
  }
  ctx.agents = {
    get: (id) => (id === 'session-1' ? realShapeAgent : undefined),
  }
  ctx.sessionProjections = {
    snapshot() {
      return {
        values: {
          userQuestions: {
            active: [{ callId: 'cold-q', questions: questionBatch, state: 'continued' }],
          },
        },
      }
    },
  }
  let answeredAgent = null
  ctx.userQuestions = {
    answer(agent) {
      answeredAgent = agent
      return true
    },
  }
  const coldAgent = { id: 'session-cold', session: session1, status: 'idle', inbox: { nextStep: [], nextTurn: [] } }
  ctx.sessions.get = (id) => (id === 'session-1' || id === 'session-cold' ? session1 : undefined)
  ctx.sessionController = {
    async resolveAgent(id) {
      if (id === 'session-cold') return { agent: coldAgent }
      return { error: Object.assign(new Error(`session "${id}" not found`), { code: 'session/not-found' }) }
    },
    async prompt(request, signal) {
      signal.throwIfAborted()
      throw Object.assign(new Error(`session "${request.sessionId}" not found`), { code: 'session/not-found' })
    },
  }

  const bridge = new DshMobBridge(ctx)
  assert.equal((await bridge.getSessionDetail('session-1')).session.running, true)
  realShapeAgent.status = 'idle'
  assert.equal((await bridge.getSessionDetail('session-1')).session.running, false)

  await bridge.answerQuestion('session-cold', { callId: 'cold-q', answers: answerBatch })
  assert.equal(answeredAgent, coldAgent)

  const server = createDshMobHttpServer(bridge)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  t.after(() => server.close())

  const res = await fetch(`http://127.0.0.1:${port}/api/v1/dsh/sessions/missing/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'ping', mode: 'queue' }),
  })
  assert.equal(res.status, 404)
  const errJson = await res.json()
  assert.match(errJson.error, /not found/)
})

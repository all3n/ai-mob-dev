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

test('incremental session detail re-sends items refined by later events and respects the cursor', async () => {
  const { ctx } = createMockDshContext()
  const bridge = new DshMobBridge(ctx)

  const full = await bridge.getSessionDetail('session-1')
  const toolCall = full.items.find(item => item.kind === 'tool_call' && item.callId === 'call-1')
  assert.equal(full.session.cursor, 6)
  assert.equal(toolCall.seq, 3)
  assert.equal(toolCall.updatedSeq, 4)
  assert.equal(toolCall.status, 'completed')

  // Polling from before the tool result must re-emit the refined call item even though its seq
  // (display position) is still 3.
  const refined = await bridge.getSessionDetail('session-1', 3)
  const refinedCall = refined.items.find(item => item.callId === 'call-1')
  assert.equal(refinedCall.status, 'completed')
  assert.equal(refinedCall.resultText, 'BUILD SUCCESSFUL in 2s')

  // Polling from the returned cursor must not resend anything already delivered.
  const afterCursor = await bridge.getSessionDetail('session-1', full.session.cursor)
  assert.deepEqual(afterCursor.items, [])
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

test('prepends approval/question listeners ahead of desktop listeners and enriches approval arguments', async () => {
  const { ctx, agent1 } = createMockDshContext()
  const orderedHandlers = new Map()
  ctx.on = (eventName, handler, options = {}) => {
    const list = orderedHandlers.get(eventName) ?? []
    if (options?.prepend) list.unshift(handler)
    else list.push(handler)
    orderedHandlers.set(eventName, list)
  }
  ctx.runWaterfall = (eventName, req) => {
    const list = orderedHandlers.get(eventName) ?? []
    let idx = 0
    const dispatch = () => {
      if (idx >= list.length) return Promise.resolve('unavailable')
      const fn = list[idx++]
      return fn(req, dispatch)
    }
    return dispatch()
  }

  // Simulate Desktop UI registering BEFORE aidevmob and blocking forever without calling next()
  ctx.on('approval/request', () => new Promise(() => {}))
  ctx.on('user-questions/request', () => new Promise(() => {}))

  // Add a pending tool/call on session-1 so approval can correlate its arguments
  agent1.session.snapshotEvents().push({
    seq: 7,
    time: 1700000008000,
    type: 'tool/call',
    data: {
      callId: 'call-rm',
      name: 'bash',
      arguments: JSON.stringify({ command: 'rm -rf /tmp/build-cache' }),
    },
  })

  const bridge = new DshMobBridge(ctx)

  const approvalOutcomePromise = ctx.runWaterfall('approval/request', {
    agent: agent1,
    toolName: 'bash',
    callId: 'call-rm',
    reason: 'Write outside workspace',
    displayReason: { en: 'Write outside workspace', zh: '写入工作区外目录' },
  })

  const detail = await bridge.getSessionDetail('session-1')
  assert.equal(detail.pendingApprovals.length, 1)
  assert.equal(detail.pendingApprovals[0].callId, 'call-rm')
  assert.match(detail.pendingApprovals[0].arguments, /rm -rf \/tmp\/build-cache/)
  assert.equal(detail.pendingApprovals[0].displayReason.zh, '写入工作区外目录')

  await bridge.decideApproval('session-1', {
    approvalId: detail.pendingApprovals[0].id,
    decision: 'allowed-once',
  })
  assert.equal(await approvalOutcomePromise, 'allowed-once')

  // Also verify user-questions/request is prepended ahead of the hanging desktop listener
  const qPromise = ctx.runWaterfall('user-questions/request', {
    agent: agent1,
    wait: { callId: 'q-prep' },
    questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }] }],
  })
  const qDetail = await bridge.getSessionDetail('session-1')
  assert.equal(qDetail.pendingQuestions.length, 1)
  await bridge.answerQuestion('session-1', {
    callId: 'q-prep',
    answers: [{ id: 'q1', selected: ['Yes'] }],
  })
  assert.deepEqual(await qPromise, { answers: [{ id: 'q1', selected: ['Yes'] }] })
})

test('exposes capabilities, executes slash commands + Chinese aliases, folds command events, and switches modes', async (t) => {
  const { ctx, agent1 } = createMockDshContext()
  const events = agent1.session.snapshotEvents()
  let currentPreset = 'workspace-write'
  let currentApprovalPolicy = 'ask'
  let planActive = false
  const policyChanges = []

  const commandDefs = [
    {
      definitionId: '@deepseek-ai/dsh-command-compact',
      name: 'compact',
      description: 'Compact older conversation history',
      async handler() {
        return { kind: 'success', text: 'Compacted 6 history items (~1200 tokens).' }
      },
    },
    {
      definitionId: '@deepseek-ai/dsh-plan-mode',
      name: 'plan',
      description: 'Enter or leave plan mode',
      input: { hint: '[off|message]' },
      async handler({ rawInput }) {
        planActive = rawInput.trim() !== 'off'
        return { kind: 'success', text: planActive ? 'Plan mode on.' : 'Plan mode off.' }
      },
    },
    {
      definitionId: '@deepseek-ai/dsh-permission-presets',
      name: 'permission',
      description: 'Switch the permission preset',
      input: { hint: '<preset>' },
      async handler({ rawInput }) {
        currentPreset = rawInput.trim()
        return { kind: 'success', text: `preset ${currentPreset}` }
      },
    },
  ]

  ctx.commands = {
    list() {
      return commandDefs.map(({ definitionId, name, description, input }) => ({
        definitionId,
        name,
        description,
        ...(input ? { input } : {}),
      }))
    },
    async execute(agent, line) {
      const m = /^\/([a-z][a-z0-9_-]*)(.*)$/s.exec(line)
      if (!m) return undefined
      const def = commandDefs.find(d => d.name === m[1])
      if (!def) return undefined
      const commandId = `cmd-${events.length}`
      events.push({
        seq: events.length,
        time: Date.now(),
        type: 'command/run',
        data: { commandId, name: def.name, args: m[2], source: { kind: 'user' } },
      })
      const result = await def.handler({ agent, rawInput: m[2] })
      events.push({
        seq: events.length,
        time: Date.now(),
        type: 'command/done',
        data: { commandId, kind: result.kind, text: result.text },
      })
      return { commandId, result }
    },
  }

  ctx.sessionSkillCatalog = {
    async list() {
      return {
        skills: [
          { name: 'dsh-doc', description: 'DeepSeek Harness docs', whenToUse: 'When inspecting dsh', modelInvocable: true },
        ],
      }
    },
  }

  const presetSpecs = {
    'workspace-write': {
      sandbox: 'workspace-write',
      approval: 'ask',
      name: 'workspace-write',
      description: 'Write inside workspace; wider retries require approval.',
    },
    'danger-full-access': {
      sandbox: 'danger-full-access',
      approval: 'never',
      name: 'danger-full-access',
      description: 'Full access without approval prompts.',
    },
  }

  ctx.approval = {
    setPolicy(agent, policy) {
      currentApprovalPolicy = policy
      policyChanges.push([agent.id, policy])
    },
  }

  ctx.permissionPresets = {
    names: Object.keys(presetSpecs),
    catalog() {
      return {
        options: Object.entries(presetSpecs).map(([value, s]) => ({
          value,
          name: s.name,
          description: s.description,
        })),
        defaultOptions: [],
        defaultPreset: 'workspace-write',
      }
    },
    current() {
      return currentPreset
    },
    resolve(name) {
      if (!presetSpecs[name]) throw new Error(`unknown preset "${name}"`)
      return presetSpecs[name]
    },
    set(_session, name) {
      if (!presetSpecs[name]) throw new Error(`unknown preset "${name}"`)
      currentPreset = name
    },
  }

  ctx.planMode = {
    get() {
      return { active: planActive }
    },
    set(_agent, active) {
      planActive = Boolean(active)
      return 'committed'
    },
  }

  const bridge = new DshMobBridge(ctx)
  const server = createDshMobHttpServer(bridge)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  t.after(() => server.close())

  // 1. Capabilities endpoint
  const capRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/capabilities`)
  assert.equal(capRes.status, 200)
  const caps = await capRes.json()
  assert.equal(caps.commands.length, 3)
  const planCmd = caps.commands.find(c => c.name === 'plan')
  assert.ok(planCmd.aliases.includes('计划'))
  assert.equal(planCmd.inputHint, '[off|message]')
  assert.equal(caps.skills.length, 1)
  assert.equal(caps.skills[0].name, 'dsh-doc')
  assert.equal(caps.permissionCatalog.currentValue, 'workspace-write')
  assert.equal(caps.permissionCatalog.options.length, 2)
  assert.deepEqual(caps.planMode, { available: true, active: false, pending: false })

  // 2. Execute /compact via /command and Chinese alias /计划 via /prompt
  const cmdRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ line: '/compact' }),
  })
  assert.equal(cmdRes.status, 200)
  const cmdJson = await cmdRes.json()
  assert.equal(cmdJson.executed, true)
  assert.match(cmdJson.result.text, /Compacted 6/)

  const aliasPromptRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/计划', mode: 'queue' }),
  })
  assert.equal(aliasPromptRes.status, 200)
  assert.equal(planActive, true)
  // Registered slash command must NOT be forwarded as a raw LLM user message
  assert.equal(agent1.prompts.length, 0)

  // Skill invocation (/dsh-doc ...) SHOULD go to the model prompt
  const skillPromptRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/dsh-doc explain hooks', mode: 'queue' }),
  })
  assert.equal(skillPromptRes.status, 200)
  assert.equal(agent1.prompts.length, 1)

  // 3. Mode switching endpoint
  const modeRes = await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ permissionPreset: 'danger-full-access', planMode: false }),
  })
  assert.equal(modeRes.status, 200)
  const modeJson = await modeRes.json()
  assert.equal(modeJson.permissionPreset, 'danger-full-access')
  assert.equal(currentApprovalPolicy, 'never')
  assert.deepEqual(policyChanges, [['session-1', 'never']])
  assert.equal(modeJson.planMode.active, false)

  // 4. Session detail includes mode state and folded command items
  const detail = await (await fetch(`${baseUrl}/api/v1/dsh/sessions/session-1`)).json()
  assert.equal(detail.session.permissionPreset, 'danger-full-access')
  assert.equal(detail.session.planMode.active, false)
  const commandItems = detail.items.filter(item => item.kind === 'command')
  assert.equal(commandItems.length, 2)
  assert.equal(commandItems[0].commandName, 'compact')
  assert.match(commandItems[0].resultText, /Compacted 6/)
})

test('never triggers Cordis uninjected property Proxy traps when optional services are absent', async () => {
  const { ctx } = createMockDshContext()
  const strictProxy = new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === 'get') {
        return (key) => Reflect.get(target, key)
      }
      if (prop === 'on' || prop === 'effect') {
        const fn = Reflect.get(target, prop)
        return typeof fn === 'function' ? fn.bind(target) : undefined
      }
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })
  const bridge = new DshMobBridge(strictProxy)
  const caps = await bridge.getSessionCapabilities('session-1')
  assert.deepEqual(caps.commands, [])
  assert.deepEqual(caps.skills, [])
  assert.equal(caps.permissionCatalog, null)
  assert.equal(caps.planMode.available, false)

  const detail = await bridge.getSessionDetail('session-1')
  assert.equal(detail.session.sessionId, 'session-1')
  assert.equal(detail.session.permissionPreset, null)
  assert.equal(detail.session.planMode.available, false)
})

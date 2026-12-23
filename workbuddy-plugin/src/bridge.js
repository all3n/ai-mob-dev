import { AcpConnection, CodeBuddyClient } from './client.js'

const PERMISSION_OPTIONS = [
  { value: 'default', name: 'Default', description: 'Ask before sensitive operations' },
  { value: 'acceptEdits', name: 'Accept edits', description: 'Allow file edits without asking' },
  { value: 'plan', name: 'Plan', description: 'Inspect before making changes' },
  { value: 'auto', name: 'Auto', description: 'Let the agent decide within policy' },
  { value: 'dontAsk', name: 'Don\'t ask', description: 'Reduce confirmation prompts' },
  { value: 'bypassPermissions', name: 'Full access', description: 'Bypass permission checks' },
]

const APPROVAL_ACTIONS = new Set(['allow', 'allowAll', 'deny', 'rejectAndExitPlan'])

function asText(value) {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (Array.isArray(value)) {
    return value.map(asText).filter(Boolean).join('\n')
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text
    if (value.content !== undefined) return asText(value.content)
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function jsonText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const GENERIC_SESSION_TITLE = /^(?:new session|session|untitled|未命名会话|新会话)$/i
const DATE_LIKE_TITLE = /^\d{4}[-_/.]\d{1,2}(?:[-_/.]\d{1,2})?(?:[ T_-]\d{1,2}(?:[:-]\d{2}){0,2})?$/
const GENERATED_WORKSPACE_DIR = /^\d{4}[-_.]\d{2}[-_.]\d{2}[-_. T]\d{2}[-_.:]\d{2}(?:[-_.:]\d{2})?$/

function isGenericTitle(value) {
  const title = String(value ?? '').trim()
  return !title || GENERIC_SESSION_TITLE.test(title) || DATE_LIKE_TITLE.test(title)
}

/** WorkBuddy creates `<...>/WorkBuddy/<timestamp>` scratch dirs for chats without a project. */
function isEphemeralWorkspace(cwd) {
  const raw = String(cwd ?? '').trim()
  if (!raw) return true
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  const leaf = normalized.split('/').pop() || ''
  if (GENERATED_WORKSPACE_DIR.test(leaf)) return true
  return /(?:^|\/)(?:tmp|temp)(?:\/|$)/i.test(normalized)
}

function workspaceGroupTitle(cwd) {
  const raw = String(cwd ?? '').trim()
  return raw ? (raw.split(/[\\/]/).filter(Boolean).pop() || raw) : 'Ungrouped'
}

function firstUserMessageText(state) {
  const item = state?.items?.find((entry) => entry.kind === 'user_message' && String(entry.text ?? '').trim())
  return item ? String(item.text) : ''
}

/** Uses the concrete conversation title for scratch chats instead of the timestamp folder name. */
function concreteTitle(rawTitle, state) {
  const title = String(rawTitle ?? '').trim()
  if (!isGenericTitle(title)) return title
  const firstLine = firstUserMessageText(state).split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
  if (firstLine && !isGenericTitle(firstLine)) return firstLine.slice(0, 80)
  return '未命名会话'
}

/** Keeps a concrete live title over generic listed titles, else derives one from the thread. */
function applySessionTitle(state, listedTitle) {
  const listed = String(listedTitle ?? '').trim()
  if (!isGenericTitle(listed)) {
    state.title = listed
    return state.title
  }
  if (!isGenericTitle(state.title)) return state.title
  state.title = concreteTitle(listed || state.title, state)
  return state.title
}

function timestampOf(update) {
  const raw = update?.timestamp ?? update?._meta?.timestamp ?? update?.['codebuddy.ai/timestamp']
  const parsed = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now()
}

function isQuestionInterruption(update) {
  const toolName = String(update?.toolName ?? '')
  if (/ask.*question|question.*ask/i.test(toolName)) return true
  const options = Array.isArray(update?.options) ? update.options.map(String) : []
  return options.length > 0 && !options.every((option) => APPROVAL_ACTIONS.has(option))
}

function modeIdForPreset(preset) {
  const normalized = String(preset ?? '').trim()
  if (normalized === 'danger-full-access' || normalized === 'fullAccess') return 'bypassPermissions'
  if (normalized === 'workspace-write') return 'default'
  if (normalized === 'plan') return 'plan'
  if (normalized === 'read-only') return 'default'
  if (normalized === 'auto') return 'auto'
  return normalized
}

function presetForMode(modeId) {
  if (modeId === 'bypassPermissions') return 'danger-full-access'
  if (modeId === 'plan') return 'plan'
  if (modeId === 'auto') return 'auto'
  if (!modeId) return null
  return 'workspace-write'
}

function newState(sessionId, now = Date.now()) {
  return {
    sessionId,
    title: 'New Session',
    cwd: '',
    createdAt: now,
    updatedAt: now,
    running: false,
    seq: -1,
    items: [],
    seenKeys: new Set(),
    pendingApprovals: new Map(),
    pendingQuestions: new Map(),
    queued: [],
    commands: [],
    modes: [],
    currentModeId: '',
    activeStream: null,
    activeAssistantId: null,
    replayLoadedAt: 0,
    replaySourceUpdatedAt: 0,
    replayInFlight: null,
  }
}

/**
 * Bridges WorkBuddy Code CLI sessions into the existing AiDevMob DSH session DTOs.
 *
 * The mobile client deliberately keeps one protocol for both agent backends, so every public
 * method below returns the same shapes as `@aidevmob/dsh-plugin`.
 */
export class WorkBuddyMobBridge {
  constructor({
    baseUrl = 'http://127.0.0.1:8321',
    token = '',
    fetchImpl = globalThis.fetch,
    listCacheMs = 1500,
    replayRefreshMs = 10000,
  } = {}) {
    this.client = new CodeBuddyClient({ baseUrl, token, fetchImpl })
    this.states = new Map()
    this.sseListeners = new Set()
    this.acp = new AcpConnection(this.client, (notification) => this.handleNotification(notification))
    this.listCacheMs = listCacheMs
    this.replayRefreshMs = replayRefreshMs
    this.sessionsCache = { at: 0, value: null }
    this.sessionsInFlight = null
    this.jobsCache = { at: 0, value: null }
    this.jobsInFlight = null
  }

  invalidateListCaches() {
    this.sessionsCache = { at: 0, value: null }
    this.jobsCache = { at: 0, value: null }
  }

  async fetchSessions() {
    if (this.sessionsCache.value && Date.now() - this.sessionsCache.at < this.listCacheMs) {
      return this.sessionsCache.value
    }
    if (this.sessionsInFlight) return this.sessionsInFlight
    const request = this.client.listSessions('*').then((result) => {
      this.sessionsCache = { at: Date.now(), value: result }
      return result
    }).finally(() => {
      if (this.sessionsInFlight === request) this.sessionsInFlight = null
    })
    this.sessionsInFlight = request
    return request
  }

  async fetchJobs() {
    if (this.jobsCache.value && Date.now() - this.jobsCache.at < this.listCacheMs) {
      return this.jobsCache.value
    }
    if (this.jobsInFlight) return this.jobsInFlight
    const request = this.client.listJobs({ all: true }).then((result) => {
      this.jobsCache = { at: Date.now(), value: result }
      return result
    }).finally(() => {
      if (this.jobsInFlight === request) this.jobsInFlight = null
    })
    this.jobsInFlight = request
    return request
  }

  stateFor(sessionId) {
    if (!this.states.has(sessionId)) this.states.set(sessionId, newState(sessionId))
    return this.states.get(sessionId)
  }

  onSseEvent(listener) {
    this.sseListeners.add(listener)
    return () => this.sseListeners.delete(listener)
  }

  emit(event) {
    for (const listener of this.sseListeners) {
      try {
        listener(event)
      } catch {
        // ignore listener failures
      }
    }
  }

  dedupeKey(update) {
    return [
      update?.sessionUpdate ?? update?.type ?? '',
      update?.messageId ?? update?.id ?? update?.toolCallId ?? update?.interruptionId ?? '',
      asText(update?.content ?? update?.text).slice(0, 256),
      update?.status ?? '',
    ].join(':')
  }

  pushItem(state, item) {
    state.seq += 1
    const stored = { ...item, seq: state.seq, timestamp: item.timestamp ?? Date.now() }
    state.items.push(stored)
    state.updatedAt = Math.max(state.updatedAt, stored.timestamp)
    this.emit({ type: 'timeline', sessionId: state.sessionId, item: stored })
    return stored
  }

  /** Marks an existing item as modified so incremental polling returns it again. */
  touchItem(state, item) {
    state.seq += 1
    item.updatedSeq = state.seq
    return item
  }

  ingestUpdate(sessionId, rawUpdate, { fromReplay = false } = {}) {
    const update = rawUpdate?.params?.update ?? rawUpdate?.update ?? rawUpdate
    if (!update || typeof update !== 'object') return
    const kind = String(update.sessionUpdate ?? update.type ?? '')
    const state = this.stateFor(sessionId || String(update.sessionId ?? ''))
    const timestamp = timestampOf(update)
    const key = this.dedupeKey(update)
    if (key && state.seenKeys.has(key)) return
    if (key) {
      state.seenKeys.add(key)
      if (state.seenKeys.size > 5000) {
        state.seenKeys = new Set([...state.seenKeys].slice(-2500))
      }
    }

    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const thinking = kind === 'agent_thought_chunk' || update.content?.type === 'thinking'
      const messageId = String(update.messageId ?? state.activeAssistantId ?? 'assistant')
      state.activeAssistantId = messageId
      let item = [...state.items].reverse().find((entry) =>
        entry.kind === 'assistant_message' && entry.callId === messageId && entry.isThinking === thinking
      )
      if (!item) {
        this.pushItem(state, {
          kind: 'assistant_message',
          role: 'assistant',
          callId: messageId,
          text: thinking ? '' : asText(update.content ?? update.text),
          thinking: thinking ? asText(update.content ?? update.text) : '',
          isThinking: thinking,
          timestamp,
          isStreaming: !fromReplay,
        })
        item = state.items[state.items.length - 1]
      } else if (thinking) {
        item.thinking += asText(update.content ?? update.text)
        this.touchItem(state, item)
      } else {
        item.text += asText(update.content ?? update.text)
        this.touchItem(state, item)
      }
      state.activeStream = {
        text: state.items.filter((entry) => entry.kind === 'assistant_message').map((entry) => entry.text).join('').slice(-4000),
        thinking: state.items.filter((entry) => entry.kind === 'assistant_message').map((entry) => entry.thinking).join('').slice(-2000),
        updatedAt: timestamp,
      }
      state.running = !fromReplay
      return
    }

    if (kind === 'user_message_chunk') {
      const messageId = String(update.messageId ?? 'user')
      const item = [...state.items].reverse().find((entry) => entry.kind === 'user_message' && entry.callId === messageId)
      if (item) {
        item.text += asText(update.content ?? update.text)
        this.touchItem(state, item)
      } else {
        this.pushItem(state, {
          kind: 'user_message',
          role: 'user',
          callId: messageId,
          text: asText(update.content ?? update.text),
          timestamp,
        })
      }
      return
    }

    if (kind === 'tool_call') {
      this.pushItem(state, {
        kind: 'tool_call',
        role: 'tool',
        callId: String(update.toolCallId ?? update.id ?? ''),
        toolName: asText(update.title ?? update.toolName ?? update.name ?? 'tool'),
        arguments: jsonText(update.input ?? update.rawInput ?? update.arguments),
        status: 'running',
        timestamp,
      })
      return
    }

    if (kind === 'tool_call_update') {
      const callId = String(update.toolCallId ?? update.id ?? '')
      const item = [...state.items].reverse().find((entry) => entry.callId === callId && entry.kind === 'tool_call')
      const status = String(update.status ?? 'completed')
      const resultText = asText(update.content ?? update.output ?? update.rawOutput)
      if (item) {
        item.status = status
        item.resultText = resultText || item.resultText
        item.isError = status === 'failed' || status === 'error'
        this.touchItem(state, item)
      } else {
        this.pushItem(state, {
          kind: 'tool_result',
          role: 'tool',
          callId,
          toolName: asText(update.toolName ?? ''),
          status,
          resultText,
          isError: status === 'failed' || status === 'error',
          timestamp,
        })
      }
      return
    }

    if (kind === 'interruption_request') {
      const interruptionId = String(update.interruptionId ?? update.id ?? '')
      const toolCallId = String(
        update.toolCallId ?? update._meta?.['codebuddy.ai/toolCallId'] ?? update.toolInput?.toolCallId ?? interruptionId
      )
      const options = Array.isArray(update.options)
        ? update.options.map((option) => ({ label: String(option), description: '' }))
        : []
      const reason = asText(update.reason)
      const toolName = asText(update.toolName ?? 'tool')
      const argumentsText = jsonText(update.toolInput ?? update.input)
      if (isQuestionInterruption(update)) {
        state.pendingQuestions.set(interruptionId, {
          callId: interruptionId,
          questions: [{
            id: 'q0',
            header: toolName,
            question: reason || 'WorkBuddy needs your input',
            detail: argumentsText.slice(0, 2000),
            multiSelect: false,
            options,
          }],
          createdAt: timestamp,
          state: 'open',
          kind: 'question',
        })
        this.emit({ type: 'question', sessionId: state.sessionId, callId: interruptionId })
      } else {
        state.pendingApprovals.set(interruptionId, {
          id: interruptionId,
          toolName,
          callId: toolCallId,
          reason,
          displayReason: {},
          arguments: argumentsText.slice(0, 2000),
          createdAt: timestamp,
          options: Array.isArray(update.options) ? update.options.map(String) : [],
        })
        this.emit({ type: 'approval', sessionId: state.sessionId, approvalId: interruptionId })
      }
      return
    }

    if (kind === 'session_end') {
      state.running = false
      state.activeStream = null
      state.activeAssistantId = null
      return
    }

    if (kind === 'available_commands_update') {
      const commands = update.availableCommands ?? update.commands ?? []
      if (Array.isArray(commands)) {
        state.commands = commands.map((command) => ({
          name: String(command.name ?? '').replace(/^\//, ''),
          aliases: Array.isArray(command.aliases) ? command.aliases.map(String) : [],
          description: asText(command.description),
          inputHint: command.inputHint ? String(command.inputHint) : null,
        })).filter((command) => command.name)
      }
      return
    }

    if (kind === 'mode_update') {
      state.modes = Array.isArray(update.availableModes)
        ? update.availableModes.map((mode) => ({ id: String(mode.id ?? mode.name ?? ''), name: asText(mode.name ?? mode.id) }))
        : state.modes
      return
    }

    if (kind === 'current_mode_update') {
      state.currentModeId = String(update.currentModeId ?? update.modeId ?? '')
      return
    }

    if (kind === 'session_info_update') {
      const title = asText(update.title)
      if (title) state.title = title
    }
  }

  handleNotification(notification) {
    const method = String(notification?.method ?? '')
    if (method !== 'session/update') return
    const sessionId = String(notification?.params?.sessionId ?? '')
    if (sessionId) this.ingestUpdate(sessionId, notification, { fromReplay: false })
  }

  async resolveSessionCwd(sessionId, cwdHint = '') {
    const hint = String(cwdHint ?? '')
    if (hint) return hint
    const state = this.states.get(sessionId)
    if (state?.cwd) return state.cwd
    try {
      const result = await this.client.listSessions('*')
      const sessions = Array.isArray(result?.sessions) ? result.sessions : []
      const match = sessions.find((session) => String(session.id ?? '') === String(sessionId))
      if (match?.cwd) return String(match.cwd)
    } catch {
      // Fall back to a cwd-less replay, which works for sessions in the CLI's own cwd.
    }
    return ''
  }

  async loadReplay(sessionId, cwdHint = '', { maxAgeMs = 0, sourceUpdatedAt = 0 } = {}) {
    const state = this.stateFor(sessionId)
    const age = state.replayLoadedAt ? Date.now() - state.replayLoadedAt : Number.POSITIVE_INFINITY
    const sameSource = Boolean(sourceUpdatedAt) && state.replaySourceUpdatedAt === Number(sourceUpdatedAt)
    if (state.replayLoadedAt && sameSource) return null
    if (state.replayLoadedAt && age < maxAgeMs) return null
    // While a turn is active the ACP stream is authoritative; avoid re-downloading full history.
    if (state.replayLoadedAt && state.running && age < 60000) return null
    if (state.replayInFlight) return state.replayInFlight
    state.replayInFlight = (async () => {
      const cwd = await this.resolveSessionCwd(sessionId, cwdHint)
      const replay = await this.client.sessionReplay(sessionId, cwd)
      const events = Array.isArray(replay?.events) ? replay.events : []
      for (const event of events) {
        this.ingestUpdate(sessionId, event, { fromReplay: true })
      }
      if (replay?.cwd) state.cwd = String(replay.cwd)
      state.replayLoadedAt = Date.now()
      if (sourceUpdatedAt) state.replaySourceUpdatedAt = Number(sourceUpdatedAt)
      return replay
    })().finally(() => {
      state.replayInFlight = null
    })
    return state.replayInFlight
  }

  async listProjects() {
    const [sessionsResult, jobsResult] = await Promise.all([
      this.fetchSessions(),
      this.fetchJobs().catch(() => ({ jobs: [] })),
    ])
    const sessions = Array.isArray(sessionsResult?.sessions) ? sessionsResult.sessions : []
    const jobs = Array.isArray(jobsResult?.jobs) ? jobsResult.jobs : []
    const jobBySession = new Map(jobs.map((job) => [String(job.sessionId ?? ''), job]))
    // Replay is the only public endpoint that exposes pending interruptions without attaching an
    // ACP writer. Failures are isolated so one cold session cannot hide the whole project list.
    await Promise.all(sessions.map((session) => {
      const sessionId = String(session.id ?? '')
      if (!sessionId) return Promise.resolve(null)
      return this.loadReplay(sessionId, String(session.cwd ?? ''), {
        maxAgeMs: this.replayRefreshMs,
        sourceUpdatedAt: Number(session.updatedAt ?? 0),
      }).catch(() => null)
    }))
    const grouped = new Map()

    for (const session of sessions) {
      const sessionId = String(session.id ?? '')
      if (!sessionId) continue
      const cwd = String(session.cwd ?? '')
      const state = this.stateFor(sessionId)
      state.cwd = cwd
      applySessionTitle(state, session.name)
      state.createdAt = Number(session.createdAt ?? state.createdAt)
      state.updatedAt = Number(session.updatedAt ?? state.updatedAt)
      const job = jobBySession.get(sessionId)
      if (job) {
        state.running = job.state === 'working' || job.state === 'blocked'
        if (job.cwd) state.cwd = String(job.cwd)
      }
      const groupId = cwd || '__ungrouped__'
      if (!grouped.has(groupId)) {
        grouped.set(groupId, {
          id: groupId,
          title: isEphemeralWorkspace(cwd)
            ? concreteTitle(state.title, state)
            : workspaceGroupTitle(cwd),
          path: cwd,
          sessions: [],
        })
      }
      const lastText = [...state.items].reverse().find((item) => item.text)?.text ?? ''
      grouped.get(groupId).sessions.push({
        sessionId,
        workspaceId: cwd || '__ungrouped__',
        title: state.title,
        cwd: state.cwd,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        running: state.running || statusRunning(session.status),
        pendingApprovalCount: state.pendingApprovals.size,
        pendingQuestionCount: state.pendingQuestions.size,
        lastMessagePreview: String(lastText).slice(0, 200),
      })
    }

    for (const job of jobs) {
      const sessionId = String(job.sessionId ?? '')
      if (!sessionId || sessions.some((session) => String(session.id ?? '') === sessionId)) continue
      const cwd = String(job.cwd ?? '')
      const state = this.stateFor(sessionId)
      applySessionTitle(state, job.name ?? job.intent)
      state.cwd = cwd
      state.createdAt = Number(job.startedAt ?? state.createdAt)
      state.updatedAt = Number(job.updatedAt ?? state.updatedAt)
      state.running = job.state === 'working' || job.state === 'blocked'
      const groupId = cwd || '__ungrouped__'
      if (!grouped.has(groupId)) {
        grouped.set(groupId, {
          id: groupId,
          title: isEphemeralWorkspace(cwd)
            ? concreteTitle(state.title, state)
            : workspaceGroupTitle(cwd),
          path: cwd,
          sessions: [],
        })
      }
      grouped.get(groupId).sessions.push({
        sessionId,
        workspaceId: groupId,
        title: state.title,
        cwd,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        running: state.running,
        pendingApprovalCount: state.pendingApprovals.size,
        pendingQuestionCount: state.pendingQuestions.size,
        lastMessagePreview: asText(job.detail ?? job.suggestedReply).slice(0, 200),
      })
    }

    return { projects: [...grouped.values()] }
  }

  async getSessionDetail(sessionId, afterSeq = -1) {
    const state = this.stateFor(sessionId)
    if (!state.replayLoadedAt) {
      await this.loadReplay(sessionId)
    } else {
      let sourceUpdatedAt = state.replaySourceUpdatedAt
      try {
        const sessions = await this.fetchSessions()
        const match = (Array.isArray(sessions?.sessions) ? sessions.sessions : [])
          .find((session) => String(session.id ?? '') === String(sessionId))
        if (match?.updatedAt) sourceUpdatedAt = Number(match.updatedAt)
      } catch {
        // Fall back to the periodic replay refresh below.
      }
      await this.loadReplay(sessionId, state.cwd, {
        maxAgeMs: this.replayRefreshMs,
        sourceUpdatedAt,
      }).catch(() => null)
    }
    const jobs = await this.fetchJobs().catch(() => ({ jobs: [] }))
    const job = (Array.isArray(jobs.jobs) ? jobs.jobs : []).find((item) => String(item.sessionId ?? '') === sessionId)
    if (job) {
      state.running = job.state === 'working' || job.state === 'blocked' || statusRunning(job.status)
    }
    if (isGenericTitle(state.title)) applySessionTitle(state, state.title)
    const cursor = state.seq
    const items = afterSeq >= 0
      ? state.items.filter((item) => (item.updatedSeq ?? item.seq) > afterSeq)
      : state.items
    return {
      session: {
        sessionId,
        title: state.title,
        cwd: state.cwd,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        running: state.running,
        cursor,
        permissionPreset: presetForMode(state.currentModeId),
        planMode: { available: true, active: state.currentModeId === 'plan', pending: false },
      },
      items,
      activeStream: state.running ? state.activeStream : null,
      queue: state.queued,
      pendingApprovals: [...state.pendingApprovals.values()].map(({ options, ...approval }) => approval),
      pendingQuestions: [...state.pendingQuestions.values()].map(({ kind, ...question }) => question),
    }
  }

  async createSession({ cwd, prompt } = {}) {
    const result = await this.acp.call('session/new', {
      workingDirectory: cwd || undefined,
      mcpServers: [],
    })
    const sessionId = String(result.sessionId ?? '')
    if (!sessionId) throw new Error('WorkBuddy did not return a sessionId')
    this.invalidateListCaches()
    if (prompt) await this.sendPrompt(sessionId, { text: prompt, mode: 'queue' })
    return { sessionId }
  }

  async sendPrompt(sessionId, { text, mode = 'queue' } = {}) {
    const promptText = String(text ?? '')
    if (!promptText.trim()) throw new Error('prompt text is required')
    this.invalidateListCaches()
    const state = this.stateFor(sessionId)
    state.queued.push({ id: `q-${Date.now()}`, mode, text: promptText })
    state.running = true

    if (mode === 'steer') {
      await this.acp.notify('session/cancel', { sessionId })
    }

    try {
      const result = await this.acp.call('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: promptText }],
      })
      const stopReason = String(result.stopReason ?? '')
      if (stopReason === 'cancelled') state.running = false
      return { queued: true, stopReason }
    } catch (err) {
      // A live session held by the CLI/TUI cannot accept an ACP writer. Fall back to the
      // live-session reply endpoint, which is the documented non-ACP path.
      const message = String(err?.message ?? err)
      if (!/writer|occup|session not found|not active/i.test(message)) throw err
      await this.client.replySession(sessionId, promptText)
      return { queued: true, fallback: 'session-reply' }
    }
  }

  async cancelSession(sessionId) {
    const state = this.stateFor(sessionId)
    await this.acp.notify('session/cancel', { sessionId }).catch(() => {})
    const jobs = await this.client.listJobs({ all: false }).catch(() => ({ jobs: [] }))
    const job = (Array.isArray(jobs.jobs) ? jobs.jobs : []).find((item) => String(item.sessionId ?? '') === sessionId)
    if (job?.id) await this.client.stopJob(job.id).catch(() => {})
    state.running = false
    state.activeStream = null
    this.invalidateListCaches()
    return { cancelled: true }
  }

  async decideApproval(sessionId, { approvalId, decision } = {}) {
    const state = this.stateFor(sessionId)
    const approval = state.pendingApprovals.get(String(approvalId ?? ''))
    if (!approval) throw new Error('approval request not found or already resolved')
    const mapped = decision === 'rejected' ? 'deny' : decision === 'allowAll' ? 'allowAll' : 'allow'
    await this.acp.call('_codebuddy.ai/resolveInterruption', {
      sessionId,
      toolCallId: approval.callId || approval.id,
      decision: mapped,
      answers: {},
    })
    state.pendingApprovals.delete(String(approvalId))
    this.invalidateListCaches()
    return { decided: true }
  }

  async answerQuestion(sessionId, { callId, answers } = {}) {
    const state = this.stateFor(sessionId)
    const pending = state.pendingQuestions.get(String(callId ?? ''))
    if (!pending) throw new Error('question request not found or already answered')
    const lines = (Array.isArray(answers) ? answers : []).map((answer) => {
      const selected = Array.isArray(answer.selected) ? answer.selected.join(', ') : ''
      const custom = String(answer.custom ?? '').trim()
      return [selected, custom].filter(Boolean).join(': ')
    }).filter(Boolean)
    const text = lines.join('\n') || 'answered'
    if (pending.kind === 'question') {
      await this.acp.call('_codebuddy.ai/resolveInterruption', {
        sessionId,
        toolCallId: callId,
        decision: 'allow',
        answers: { feedback: text },
      })
    } else {
      await this.client.replySession(sessionId, text)
    }
    state.pendingQuestions.delete(String(callId))
    this.invalidateListCaches()
    return { answered: true }
  }

  async getSessionCapabilities(sessionId) {
    const state = this.stateFor(sessionId)
    return {
      commands: state.commands,
      skills: [],
      permissionCatalog: {
        options: state.modes.length
          ? state.modes
          : PERMISSION_OPTIONS,
        defaultPreset: 'default',
        currentValue: state.currentModeId || 'default',
      },
      planMode: {
        available: true,
        active: state.currentModeId === 'plan',
        pending: false,
      },
    }
  }

  async executeCommand(sessionId, { line } = {}) {
    const commandLine = String(line ?? '').trim()
    if (!commandLine) throw new Error('command line is required')
    const normalized = commandLine.startsWith('/') ? commandLine : `/${commandLine}`
    const commandName = normalized.slice(1).split(/\s+/)[0]
    await this.sendPrompt(sessionId, { text: normalized, mode: 'queue' })
    return {
      executed: true,
      commandId: `cmd-${Date.now()}`,
      commandName,
      result: { kind: 'success', text: 'Command submitted to WorkBuddy' },
    }
  }

  async setSessionMode(sessionId, { permissionPreset, planMode } = {}) {
    const state = this.stateFor(sessionId)
    const modeId = planMode === true
      ? 'plan'
      : planMode === false && permissionPreset === undefined
        ? 'default'
        : modeIdForPreset(permissionPreset)
    if (modeId) {
      await this.acp.call('session/set_mode', { sessionId, modeId })
      state.currentModeId = modeId
      this.invalidateListCaches()
    }
    return {
      permissionPreset: presetForMode(state.currentModeId),
      planMode: {
        available: true,
        active: state.currentModeId === 'plan',
        pending: false,
      },
      planOutcome: 'noop',
    }
  }

  async close() {
    await this.acp.close()
    this.sseListeners.clear()
  }
}

function statusRunning(status) {
  return status === 'busy' || status === 'waiting'
}

import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { MobileAssistantStream } from './stream.js'
import { interactionError, validateAnswers } from './questions.js'
import { aliasesForDescriptor, parseSlashInput, resolveSlashCommand } from './commands.js'

/**
 * Extract readable text from a message content array or value.
 */
export function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text)
    } else if (part.type === 'image') {
      parts.push('[Image]')
    } else if (part.type === 'file') {
      parts.push(`[File: ${part.name ?? part.receiptId ?? 'attachment'}]`)
    }
  }
  return parts.join('\n').trim()
}

/**
 * Extract thinking/reasoning text from an assistant message content array or stream.
 */
export function extractThinkingFromAssistant(message, stream) {
  const parts = []
  if (message && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue
      if ((block.type === 'thinking' || block.type === 'reasoning') && typeof (block.thinking ?? block.text) === 'string') {
        parts.push(block.thinking ?? block.text)
      }
    }
  }
  if (parts.length === 0 && Array.isArray(stream)) {
    for (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if ((chunk.type === 'thinking-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'thinking') && typeof (chunk.delta ?? chunk.thinking ?? chunk.text) === 'string') {
        parts.push(chunk.delta ?? chunk.thinking ?? chunk.text)
      }
    }
  }
  return parts.join('').trim()
}

/**
 * Extract assistant text from an assistant message content array or stream.
 */
export function extractTextFromAssistant(message, stream) {
  const parts = []
  if (message && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }
  if (parts.length === 0 && Array.isArray(stream)) {
    for (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if ((chunk.type === 'text-delta' || chunk.type === 'text') && typeof (chunk.delta ?? chunk.text) === 'string') {
        parts.push(chunk.delta ?? chunk.text)
      }
    }
  }
  return parts.join('').trim()
}

/**
 * Convert raw DSH session events into mobile-friendly timeline items and derived metadata.
 */
export function buildSessionDigest(events = [], header = {}) {
  let title = ''
  let updatedAt = Number(header?.createdAt ?? Date.now())
  let lastMessagePreview = ''
  let turnOpen = false
  const items = []
  const toolCallsById = new Map()
  const commandsById = new Map()

  for (const rawEvent of events) {
    const event = rawEvent?.event ?? rawEvent
    if (!event || typeof event !== 'object') continue
    const seq = typeof event.seq === 'number' ? event.seq : items.length
    const time = typeof event.time === 'number' ? event.time : updatedAt
    if (time > updatedAt) updatedAt = time
    const data = event.data ?? {}

    switch (event.type) {
      case 'session/title': {
        if (typeof data.title === 'string' && data.title.trim() !== '') {
          title = data.title.trim()
        }
        break
      }
      case 'turn/start': {
        turnOpen = true
        break
      }
      case 'turn/end': {
        turnOpen = false
        const reason = data.reason
        if (reason && reason.kind === 'error' && reason.error) {
          const errMsg = reason.error.message ?? String(reason.error)
          items.push({
            seq,
            timestamp: time,
            kind: 'error',
            role: 'system',
            text: `Error: ${errMsg}`,
          })
          lastMessagePreview = `Error: ${errMsg}`
        }
        break
      }
      case 'user/message': {
        const sourceKind = data.source?.kind
        // Skip internal synthetic context injections unless user-authored or question reply
        if (sourceKind && sourceKind !== 'user' && sourceKind !== 'user-question-reply' && sourceKind !== 'im') {
          break
        }
        const text = extractTextFromContent(data.content)
        if (!text) break
        if (!title) {
          title = text.split('\n')[0].slice(0, 60)
        }
        lastMessagePreview = text.slice(0, 120)
        items.push({
          seq,
          timestamp: time,
          kind: 'user_message',
          role: 'user',
          text,
        })
        break
      }
      case 'assistant/message': {
        const text = extractTextFromAssistant(data.message, data.stream)
        const thinking = extractThinkingFromAssistant(data.message, data.stream)
        if (text) lastMessagePreview = text.slice(0, 120)
        else if (thinking && !lastMessagePreview) lastMessagePreview = `[Thinking] ${thinking.slice(0, 100)}`
        if (text || thinking) {
          items.push({
            seq,
            timestamp: time,
            kind: 'assistant_message',
            role: 'assistant',
            text,
            thinking,
            interrupted: Boolean(data.interrupted),
          })
        }
        break
      }
      case 'tool/call': {
        const callId = String(data.callId ?? `call-${seq}`)
        const toolName = String(data.name ?? 'tool')
        const rawArgs = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {})
        const item = {
          seq,
          timestamp: time,
          kind: 'tool_call',
          role: 'tool',
          callId,
          toolName,
          arguments: rawArgs.slice(0, 1000),
          status: 'running',
          resultText: '',
          isError: false,
        }
        toolCallsById.set(callId, item)
        items.push(item)
        if (!lastMessagePreview) {
          lastMessagePreview = `Tool: ${toolName}`
        }
        break
      }
      case 'tool/result': {
        const msg = data.message ?? {}
        const callId = String(msg.callId ?? data.callId ?? '')
        const resultText = extractTextFromContent(msg.content) || (data.error?.reason ?? data.error?.message ?? '')
        const isError = Boolean(msg.isError || data.error)
        const existing = toolCallsById.get(callId)
        if (existing) {
          existing.status = isError ? 'error' : 'completed'
          existing.resultText = resultText.slice(0, 2000)
          existing.isError = isError
          // Incremental polling filters on updatedSeq so an item that was refined by a later
          // event is re-sent even though its display seq (and position) stays unchanged.
          existing.updatedSeq = Math.max(existing.updatedSeq ?? existing.seq, seq)
        } else {
          items.push({
            seq,
            timestamp: time,
            kind: 'tool_result',
            role: 'tool',
            callId,
            toolName: String(msg.name ?? 'tool'),
            arguments: '',
            status: isError ? 'error' : 'completed',
            resultText: resultText.slice(0, 2000),
            isError,
          })
        }
        break
      }
      case 'command/run': {
        const commandId = String(data.commandId ?? `cmd-${seq}`)
        const commandName = String(data.name ?? 'command')
        const commandArgs = typeof data.args === 'string' ? data.args.trim() : ''
        const label = commandArgs ? `/${commandName} ${commandArgs}` : `/${commandName}`
        const item = {
          seq,
          timestamp: time,
          kind: 'command',
          role: 'system',
          callId: commandId,
          toolName: label,
          commandName,
          arguments: commandArgs,
          status: 'running',
          resultText: '',
          isError: false,
        }
        commandsById.set(commandId, item)
        items.push(item)
        lastMessagePreview = label.slice(0, 120)
        break
      }
      case 'command/done': {
        const commandId = String(data.commandId ?? '')
        const isError = data.kind === 'error'
        const resultText = typeof data.text === 'string' ? data.text : ''
        const existing = commandsById.get(commandId)
        if (existing) {
          existing.status = isError ? 'error' : 'completed'
          existing.resultText = resultText.slice(0, 2000)
          existing.isError = isError
          existing.updatedSeq = Math.max(existing.updatedSeq ?? existing.seq, seq)
        } else {
          items.push({
            seq,
            timestamp: time,
            kind: 'command',
            role: 'system',
            callId: commandId,
            toolName: '/command',
            commandName: 'command',
            arguments: '',
            status: isError ? 'error' : 'completed',
            resultText: resultText.slice(0, 2000),
            isError,
          })
        }
        if (resultText) lastMessagePreview = resultText.slice(0, 120)
        break
      }
      default:
        break
    }
  }

  return {
    title: title || 'New Session',
    updatedAt,
    lastMessagePreview,
    turnOpen,
    items,
  }
}

/**
 * Bridge between DeepSeek Harness runtime services and the AiDevMob mobile HTTP API.
 */
export class DshMobBridge {
  constructor(ctx) {
    this.ctx = ctx
    /** @type {Map<string, Map<string, { id: string, sessionId: string, toolName: string, callId?: string, reason?: string, createdAt: number, resolve: (outcome: string) => void }>>} */
    this.pendingApprovals = new Map()
    /** @type {Map<string, Map<string, { callId: string, sessionId: string, questions: any[], createdAt: number, resolve?: (answer: any) => void }>>} */
    this.pendingQuestions = new Map()
    /** @type {Map<string, { text: string, thinking: string, updatedAt: number }>} */
    this.liveStreams = new Map()
    /** @type {Set<(event: any) => void>} */
    this.sseListeners = new Set()

    this.installHooks()
    ctx?.effect?.(() => () => {
      for (const requests of this.pendingQuestions.values()) {
        for (const request of requests.values()) request.reject(new Error('Mobile bridge disposed'))
      }
      for (const requests of this.pendingApprovals.values()) {
        for (const request of requests.values()) request.resolve('cancelled')
      }
      this.liveStreams.clear()
      this.sseListeners.clear()
    }, 'aidevmob: interaction cleanup')
  }

  installHooks() {
    const ctx = this.ctx
    if (!ctx || typeof ctx.on !== 'function') return

    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
      if (!sessionId || !frame) return
      let stream = this.liveStreams.get(sessionId)
      if (!stream) {
        stream = new MobileAssistantStream()
        this.liveStreams.set(sessionId, stream)
      }
      stream.accept(frame)
      this.broadcastSse({ type: 'assistant_stream', sessionId })
    }, { global: true })

    ctx.on('agent/disposed', ({ agent }) => {
      const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
      this.liveStreams.delete(sessionId)
      for (const request of this.pendingQuestions.get(sessionId)?.values() ?? []) {
        request.reject(new Error('Agent disposed'))
      }
    }, { global: true })

    ctx.on('user-questions/request', (request, next) => this.requestQuestions(request, next), { prepend: true, global: true })

    // Prepend approval listener ahead of Desktop/Web Remote Event listeners while still racing next()
    ctx.on('approval/request', (req, next) => {
      const sessionId = String(req?.agent?.id ?? req?.agent?.session?.id ?? '')
      if (!sessionId) return typeof next === 'function' ? next() : Promise.resolve('unavailable')

      const approvalId = `mob-approval-${randomUUID()}`
      let sessionMap = this.pendingApprovals.get(sessionId)
      if (!sessionMap) {
        sessionMap = new Map()
        this.pendingApprovals.set(sessionId, sessionMap)
      }

      return new Promise((resolve) => {
        let settled = false
        const cleanup = () => {
          sessionMap.delete(approvalId)
          if (sessionMap.size === 0) this.pendingApprovals.delete(sessionId)
        }
        const finish = (outcome) => {
          if (settled) return
          settled = true
          cleanup()
          this.broadcastSse({ type: 'approval_settled', sessionId, approvalId, outcome })
          resolve(outcome)
        }

        const displayReason = req.displayReason && typeof req.displayReason === 'object'
          ? { ...req.displayReason }
          : undefined

        const entry = {
          id: approvalId,
          sessionId,
          toolName: String(req.toolName ?? 'tool'),
          callId: req.callId ? String(req.callId) : undefined,
          reason: req.reason ? String(req.reason) : undefined,
          displayReason,
          createdAt: Date.now(),
          resolve: finish,
        }
        sessionMap.set(approvalId, entry)
        this.broadcastSse({
          type: 'approval_requested',
          sessionId,
          approval: {
            id: entry.id,
            toolName: entry.toolName,
            callId: entry.callId,
            reason: entry.reason,
            displayReason: entry.displayReason,
            createdAt: entry.createdAt,
          },
        })

        if (req.signal) {
          if (req.signal.aborted) {
            finish('cancelled')
            return
          }
          req.signal.addEventListener('abort', () => finish('cancelled'), { once: true })
        }

        // Also delegate to downstream answerer if one exists (e.g., Web UI or TUI) and race them!
        if (typeof next === 'function') {
          Promise.resolve()
            .then(() => next())
            .then((downstreamOutcome) => {
              if (!settled && (downstreamOutcome === 'allowed-once' || downstreamOutcome === 'rejected')) {
                finish(downstreamOutcome)
              }
            })
            .catch(() => {})
        }
      })
    }, { prepend: true, global: true })

    // Track session events for SSE push and cleaning up live stream state
    ctx.on('session/event', (session, event) => {
      const sessionId = String(session?.id ?? '')
      if (!sessionId) return
      if (event?.type === 'assistant/message' || event?.type === 'assistant/attempt' || event?.type === 'turn/end') {
        this.liveStreams.delete(sessionId)
      }
      this.broadcastSse({
        type: 'session_event',
        sessionId,
        seq: event?.seq,
        eventType: event?.type,
      })
    }, { global: true })
  }

  requestQuestions(request, next) {
    const sessionId = String(request.agent?.session?.id ?? request.agent?.id ?? '')
    if (!sessionId) return next()
    const callId = String(request.wait?.callId ?? `mob-question-${randomUUID()}`)
    return new Promise((resolve, reject) => {
      if (request.signal?.aborted) {
        reject(request.signal.reason ?? new Error('Question cancelled'))
        return
      }
      let requests = this.pendingQuestions.get(sessionId)
      if (!requests) {
        requests = new Map()
        this.pendingQuestions.set(sessionId, requests)
      }
      let settled = false
      const finish = (answer, error) => {
        if (settled) return
        settled = true
        request.signal?.removeEventListener('abort', abort)
        requests.delete(callId)
        if (requests.size === 0) this.pendingQuestions.delete(sessionId)
        this.broadcastSse({ type: 'question_settled', sessionId, callId })
        if (error) reject(error)
        else resolve(answer)
      }
      const abort = () => finish(undefined, request.signal.reason ?? new Error('Question cancelled'))
      requests.set(callId, {
        callId, questions: request.questions, createdAt: Date.now(), state: 'open',
        resolve: answer => finish(answer), reject: error => finish(undefined, error),
      })
      request.signal?.addEventListener('abort', abort, { once: true })
      this.broadcastSse({ type: 'question_requested', sessionId, callId })
      if (typeof next === 'function') {
        Promise.resolve().then(() => next()).then(answer => {
          if (answer && Array.isArray(answer.answers)) finish(answer)
        }).catch(() => {})
      }
    })
  }

  broadcastSse(payload) {
    for (const listener of this.sseListeners) {
      try {
        listener(payload)
      } catch {
        // ignore listener failure
      }
    }
  }

  onSseEvent(listener) {
    this.sseListeners.add(listener)
    return () => this.sseListeners.delete(listener)
  }

  /**
   * Safely look up an optional host or agent-preset-scoped service without triggering Cordis's
   * uninjected property getter Proxy trap (`cannot get property "..." without inject`).
   */
  getService(name, agent = undefined) {
    if (!this.ctx) return undefined
    if (typeof this.ctx.get === 'function') {
      if (agent) {
        try {
          const presets = this.ctx.get('agentPresets')
          const scoped = presets?.serviceFor?.(agent, name)
          if (scoped !== undefined) return scoped
        } catch {
          // ignore preset lookup failure
        }
        try {
          const fromAgentCtx = agent?.ctx?.get?.(name)
          if (fromAgentCtx !== undefined) return fromAgentCtx
        } catch {
          // ignore agent.ctx lookup failure
        }
      }
      try {
        return this.ctx.get(name)
      } catch {
        return undefined
      }
    }
    return this.ctx[name]
  }

  /**
   * Read events and header for a session (live in ctx.sessions or cold via ctx.sessionQuery / ctx.sessionPersistence).
   */
  async readSessionData(sessionId) {
    const sessions = this.getService('sessions')
    const liveSession = sessions?.get?.(sessionId)
    if (liveSession) {
      const events = typeof liveSession.snapshotEvents === 'function'
        ? liveSession.snapshotEvents()
        : (liveSession.events ?? [])
      return {
        header: liveSession.header ?? { id: sessionId, createdAt: Date.now() },
        events,
        liveSession,
      }
    }

    const sessionQuery = this.getService('sessionQuery')
    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      const obs = await sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
      try {
        return {
          header: obs.header,
          events: obs.events ?? [],
          liveSession: undefined,
        }
      } finally {
        if (typeof obs[Symbol.dispose] === 'function') {
          obs[Symbol.dispose]()
        }
      }
    }

    const persistence = this.getService('sessionPersistence')
    if (persistence && typeof persistence.read === 'function') {
      const stored = await persistence.read(sessionId)
      if (stored) {
        return {
          header: stored.header ?? { id: sessionId, createdAt: Date.now() },
          events: stored.events ?? [],
          liveSession: undefined,
        }
      }
    }

    return null
  }

  /**
   * Determine if a session is currently running.
   */
  isSessionRunning(sessionId, digestTurnOpen = false) {
    const agents = this.getService('agents')
    const agent = agents?.get?.(sessionId)
    if (agent) {
      if (typeof agent.status === 'string') return agent.status === 'running'
      if (typeof agent.running === 'boolean') return agent.running
      if (typeof agent.isRunning === 'function') return Boolean(agent.isRunning())
    }
    return Boolean(digestTurnOpen && agent)
  }

  /**
   * Build a SessionSummaryDto for a sessionId.
   */
  async buildSessionSummary(sessionId, workspaceId = '', fallbackMeta = {}) {
    let title = fallbackMeta.title ?? ''
    let cwd = fallbackMeta.cwd ?? ''
    let createdAt = Number(fallbackMeta.createdAt ?? Date.now())
    let updatedAt = Number(fallbackMeta.updatedAt ?? createdAt)
    let lastMessagePreview = fallbackMeta.lastMessagePreview ?? ''
    let running = Boolean(fallbackMeta.running)

    try {
      const data = await this.readSessionData(sessionId)
      if (data) {
        cwd = data.header?.cwd ?? cwd
        createdAt = Number(data.header?.createdAt ?? createdAt)
        const digest = buildSessionDigest(data.events, data.header)
        if (!title || title === 'New Session') title = digest.title
        updatedAt = Math.max(updatedAt, digest.updatedAt)
        lastMessagePreview = digest.lastMessagePreview || lastMessagePreview
        running = this.isSessionRunning(sessionId, digest.turnOpen)
      }
    } catch {
      // Fallback to metadata if reading full events fails
    }

    const sessionTitleSvc = this.getService('sessionTitle')
    const sessions = this.getService('sessions')
    const liveSession = sessions?.get?.(sessionId)
    if (liveSession && sessionTitleSvc && typeof sessionTitleSvc.get === 'function') {
      try {
        const snap = sessionTitleSvc.get(liveSession)
        if (snap?.title) title = snap.title
      } catch {
        // ignore
      }
    }

    const pendingApprovalCount = this.pendingApprovals.get(sessionId)?.size ?? 0
    const pendingQuestionCount = this.getPendingQuestionsForSession(sessionId).length

    return {
      sessionId: String(sessionId),
      workspaceId: String(workspaceId || ''),
      title: title || 'New Session',
      cwd: String(cwd || ''),
      createdAt,
      updatedAt,
      running,
      pendingApprovalCount,
      pendingQuestionCount,
      lastMessagePreview,
    }
  }

  /**
   * List all projects (workspaces) and their sessions, plus ungrouped sessions.
   */
  async listProjects() {
    const workspaceRegistry = this.getService('workspaceRegistry')
    const sessionController = this.getService('sessionController')
    const sessions = this.getService('sessions')

    // Map known session summaries from sessionController.list() if available
    const summaryById = new Map()
    if (sessionController && typeof sessionController.list === 'function') {
      try {
        const listRes = await sessionController.list({}, new AbortController().signal)
        for (const item of listRes?.items ?? []) {
          if (item?.origin === 'subagent') continue
          const projTitle = item?.projections?.values?.sessionTitle?.title
          summaryById.set(String(item.sessionId), {
            sessionId: String(item.sessionId),
            title: projTitle ?? item.title ?? '',
            cwd: item.cwd ?? '',
            createdAt: item.createdAt ?? item.updatedAt ?? Date.now(),
            updatedAt: item.updatedAt ?? Date.now(),
            running: Boolean(item.running),
          })
        }
      } catch {
        // fallback below
      }
    }

    if (sessions && typeof sessions.list === 'function') {
      for (const s of sessions.list()) {
        if (s?.header?.origin === 'subagent') continue
        const sid = String(s.id)
        if (!summaryById.has(sid)) {
          summaryById.set(sid, {
            sessionId: sid,
            cwd: s.header?.cwd ?? '',
            createdAt: s.header?.createdAt ?? Date.now(),
            updatedAt: s.header?.createdAt ?? Date.now(),
          })
        }
      }
    }

    const archivedIds = new Set(
      (workspaceRegistry?.archivedSessionIds ?? []).map(id => String(id))
    )
    const groupedSessionIds = new Set()
    const projects = []

    const rawWorkspaces = typeof workspaceRegistry?.list === 'function'
      ? workspaceRegistry.list()
      : []

    for (const ws of rawWorkspaces) {
      const wsId = String(ws.id ?? ws.workspaceId ?? '')
      const wsPath = String(ws.path ?? '')
      const wsTitle = String(ws.title || basename(wsPath) || wsId)
      const sessionIds = (ws.sessionIds ?? []).map(id => String(id)).filter(id => !archivedIds.has(id))

      const wsSessions = []
      for (const sid of sessionIds) {
        groupedSessionIds.add(sid)
        const meta = summaryById.get(sid) ?? { cwd: wsPath }
        const summary = await this.buildSessionSummary(sid, wsId, meta)
        wsSessions.push(summary)
      }
      wsSessions.sort((a, b) => b.updatedAt - a.updatedAt)

      projects.push({
        id: wsId,
        title: wsTitle,
        path: wsPath,
        sessions: wsSessions,
      })
    }

    // Collect ungrouped sessions
    const ungroupedSessions = []
    for (const [sid, meta] of summaryById.entries()) {
      if (groupedSessionIds.has(sid) || archivedIds.has(sid)) continue
      // Try matching by cwd to an existing project first
      const matchingProject = projects.find(p => p.path && meta.cwd && p.path === meta.cwd)
      const summary = await this.buildSessionSummary(sid, matchingProject?.id ?? '', meta)
      if (matchingProject) {
        matchingProject.sessions.push(summary)
        matchingProject.sessions.sort((a, b) => b.updatedAt - a.updatedAt)
      } else {
        ungroupedSessions.push(summary)
      }
    }
    ungroupedSessions.sort((a, b) => b.updatedAt - a.updatedAt)

    if (ungroupedSessions.length > 0 || projects.length === 0) {
      projects.push({
        id: '__ungrouped__',
        title: 'Ungrouped',
        path: process.cwd(),
        sessions: ungroupedSessions,
      })
    }

    return { projects }
  }

  /**
   * Read pending user questions for a session (both plugin-intercepted and projection-continued).
   */
  getPendingQuestionsForSession(sessionId) {
    const result = []
    const map = this.pendingQuestions.get(sessionId)
    if (map) {
      for (const q of map.values()) {
        result.push({
          callId: q.callId,
          questions: q.questions,
          createdAt: q.createdAt,
            state: q.state,
        })
      }
    }

    // Also inspect sessionProjections for continued userQuestions if present
    try {
      const sessions = this.getService('sessions')
      const sessionProjections = this.getService('sessionProjections')
      const liveSession = sessions?.get?.(sessionId)
      if (liveSession && sessionProjections && typeof sessionProjections.snapshot === 'function') {
        const snap = sessionProjections.snapshot(liveSession)
        const activeQuestions = snap?.values?.userQuestions?.active ?? []
        for (const q of activeQuestions) {
          if (!result.some(item => item.callId === String(q.callId))) {
            result.push({
              callId: String(q.callId),
              questions: q.questions ?? [],
              createdAt: Date.now(),
              state: q.state,
            })
          }
        }
      }
    } catch {
      // ignore projection read failure
    }
    return result
  }

  /**
   * Get detailed session timeline, queue, pending approvals, and pending questions.
   */
  async getSessionDetail(sessionId, afterSeq = -1) {
    const data = await this.readSessionData(sessionId)
    if (!data) {
      const err = new Error(`Session "${sessionId}" not found`)
      err.statusCode = 404
      throw err
    }

    const digest = buildSessionDigest(data.events, data.header)
    const running = this.isSessionRunning(sessionId, digest.turnOpen)
    const filteredItems = afterSeq >= 0
      ? digest.items.filter(item => (item.updatedSeq ?? item.seq) > afterSeq)
      : digest.items

    const agents = this.getService('agents')
    const agent = agents?.get?.(sessionId)
    const queue = []
    if (agent?.inbox) {
      for (const msg of agent.inbox.nextStep ?? []) {
        queue.push({
          id: String(msg.id ?? ''),
          mode: 'steer',
          text: extractTextFromContent(msg.content),
        })
      }
      for (const msg of agent.inbox.nextTurn ?? []) {
        queue.push({
          id: String(msg.id ?? ''),
          mode: 'queue',
          text: extractTextFromContent(msg.content),
        })
      }
    }

    const pendingApprovals = Array.from(this.pendingApprovals.get(sessionId)?.values() ?? []).map(a => ({
      id: a.id,
      toolName: a.toolName,
      callId: a.callId,
      reason: a.reason,
      ...(a.displayReason ? { displayReason: a.displayReason } : {}),
      arguments: a.callId ? this.findToolCallArguments(data.events, a.callId) : '',
      createdAt: a.createdAt,
    }))
    const pendingQuestions = this.getPendingQuestionsForSession(sessionId)
    const activeStream = this.liveStreams.get(sessionId)?.snapshot() ?? null
    const modeState = await this.readSessionModeState(sessionId, data.liveSession)
    const cursor = data.events.length > 0
      ? (data.events[data.events.length - 1]?.seq ?? data.events.length - 1)
      : -1

    return {
      session: {
        sessionId: String(sessionId),
        title: digest.title,
        cwd: String(data.header?.cwd ?? ''),
        createdAt: Number(data.header?.createdAt ?? Date.now()),
        updatedAt: digest.updatedAt,
        running,
        cursor,
        permissionPreset: modeState.permissionPreset,
        planMode: modeState.planMode,
      },
      items: filteredItems,
      activeStream,
      queue,
      pendingApprovals,
      pendingQuestions,
    }
  }

  /**
   * Create a new session in a workspace or cwd, optionally sending an initial prompt.
   */
  async createSession({ workspaceId, cwd, prompt } = {}) {
    const sessionController = this.getService('sessionController')
    const workspaceRegistry = this.getService('workspaceRegistry')
    const agents = this.getService('agents')

    const effectiveWorkspaceId = workspaceId && workspaceId !== '__ungrouped__' ? workspaceId : undefined
    let sessionId

    if (sessionController && typeof sessionController.create === 'function') {
      const req = effectiveWorkspaceId
        ? { workspaceId: effectiveWorkspaceId }
        : { cwd: cwd || process.cwd() }
      const created = await sessionController.create(req)
      sessionId = String(created.sessionId)
    } else if (agents && typeof agents.create === 'function') {
      let targetCwd = cwd || process.cwd()
      let ws
      if (effectiveWorkspaceId && workspaceRegistry?.get) {
        ws = workspaceRegistry.get(effectiveWorkspaceId)
        if (ws?.path) targetCwd = ws.path
      }
      const newId = `session-${randomUUID()}`
      const defaultModel = this.getService('agentDefaultModel')?.currentSelection?.() ?? {}
      await agents.create({
        sessionId: newId,
        meta: { cwd: targetCwd },
        agentOptions: defaultModel,
      })
      if (ws && typeof ws.attachSession === 'function') {
        await ws.attachSession(newId)
      }
      sessionId = newId
    } else {
      throw new Error('No session creation service (sessionController or agents) is available')
    }

    if (typeof prompt === 'string' && prompt.trim() !== '') {
      await this.sendPrompt(sessionId, { text: prompt.trim(), mode: 'queue' })
    }

    return { sessionId }
  }

  findToolCallArguments(events = [], callId) {
    if (!callId || !Array.isArray(events)) return ''
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]?.event ?? events[i]
      if (ev?.type === 'tool/call' && String(ev.data?.callId ?? '') === String(callId)) {
        const raw = ev.data?.arguments
        if (typeof raw === 'string') return raw.slice(0, 2000)
        if (raw !== undefined) return JSON.stringify(raw, null, 2).slice(0, 2000)
      }
    }
    return ''
  }

  async resolveOrWakeAgent(sessionId) {
    const agents = this.getService('agents')
    const existing = agents?.get?.(sessionId)
    if (existing) return existing

    const sessionController = this.getService('sessionController')
    if (sessionController && typeof sessionController.resolveAgent === 'function') {
      const resolved = await sessionController.resolveAgent(sessionId)
      if (resolved && 'error' in resolved && resolved.error) {
        throw resolved.error
      }
      if (resolved && 'agent' in resolved && resolved.agent) {
        return resolved.agent
      }
    }

    if (agents && typeof agents.resume === 'function') {
      const handle = await agents.resume({ sessionId })
      const resumed = handle?.agent ?? agents.get?.(sessionId)
      if (resumed) return resumed
    }

    throw interactionError(`Session "${sessionId}" not found or cannot be resumed`, 404)
  }

  async readSessionModeState(sessionId, liveSession) {
    const agents = this.getService('agents')
    const agent = agents?.get?.(sessionId)
    const permissionPresets = this.getService('permissionPresets', agent)
    const planModeSvc = this.getService('planMode', agent)
    const commandsSvc = this.getService('commands', agent)
    const sessionProjections = this.getService('sessionProjections')
    const sessionQuery = this.getService('sessionQuery')
    const sessions = this.getService('sessions')

    const sessionObj = liveSession ?? sessions?.get?.(sessionId)

    let permissionPreset = null
    if (permissionPresets && sessionObj && typeof permissionPresets.current === 'function') {
      try {
        permissionPreset = String(permissionPresets.current(sessionObj))
      } catch {
        // fallback below
      }
    }

    let projSnap = null
    if (sessionObj && sessionProjections && typeof sessionProjections.snapshot === 'function') {
      try {
        projSnap = sessionProjections.snapshot(sessionObj)
      } catch {
        projSnap = null
      }
    }

    if (!permissionPreset && projSnap?.values?.permissions?.currentValue) {
      permissionPreset = String(projSnap.values.permissions.currentValue)
    }

    let hasPlanCommand = false
    if (commandsSvc && agent && typeof commandsSvc.find === 'function') {
      try {
        hasPlanCommand = Boolean(commandsSvc.find(agent, 'plan'))
      } catch {
        hasPlanCommand = false
      }
    }

    let planMode = {
      available: Boolean(planModeSvc) || hasPlanCommand || Boolean(projSnap?.values?.plan),
      active: false,
      pending: false,
    }

    if (planModeSvc && agent && typeof planModeSvc.get === 'function') {
      try {
        const st = planModeSvc.get(agent)
        const hasPending = typeof st?.pending === 'boolean' && st.pending !== Boolean(st?.active)
        const active = typeof st?.pending === 'boolean' ? st.pending : Boolean(st?.active)
        planMode = { available: true, active, pending: hasPending }
      } catch {
        // fallback to projections below
      }
    } else if (projSnap?.values?.plan) {
      planMode = {
        available: true,
        active: Boolean(projSnap.values.plan.active),
        pending: Boolean(projSnap.values.plan.pending),
      }
    } else if (!sessionObj && sessionQuery && typeof sessionQuery.observeSession === 'function') {
      try {
        const obs = await sessionQuery.observeSession(sessionId)
        try {
          if (!permissionPreset && obs?.projections?.values?.permissions?.currentValue) {
            permissionPreset = String(obs.projections.values.permissions.currentValue)
          }
          if (obs?.projections?.values?.plan) {
            planMode = {
              available: true,
              active: Boolean(obs.projections.values.plan.active),
              pending: Boolean(obs.projections.values.plan.pending),
            }
          }
        } finally {
          if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]()
        }
      } catch {
        // ignore cold projection failure
      }
    }

    if (!permissionPreset && permissionPresets && typeof permissionPresets.catalog === 'function') {
      try {
        permissionPreset = permissionPresets.catalog()?.defaultPreset ?? null
      } catch {
        permissionPreset = null
      }
    }

    return { permissionPreset, planMode }
  }

  /**
   * Read slash commands, skills, permission presets catalog, and plan mode state for a session.
   */
  async getSessionCapabilities(sessionId) {
    const data = await this.readSessionData(sessionId)
    if (!data) {
      throw interactionError(`Session "${sessionId}" not found`, 404)
    }

    const agents = this.getService('agents')
    let agent = agents?.get?.(sessionId)
    const commandsSvc = this.getService('commands', agent)
    const skillCatalogSvc = this.getService('sessionSkillCatalog')
    const permissionPresets = this.getService('permissionPresets', agent)

    let descriptors = []
    if (commandsSvc && typeof commandsSvc.list === 'function') {
      try {
        if (!agent) {
          agent = await this.resolveOrWakeAgent(sessionId)
        }
        descriptors = Array.from(commandsSvc.list(agent))
      } catch {
        try {
          descriptors = Array.from(commandsSvc.list(agent))
        } catch {
          descriptors = []
        }
      }
    }

    const commands = descriptors.map(d => ({
      name: String(d.name),
      aliases: aliasesForDescriptor(d),
      description: String(d.description ?? ''),
      inputHint: typeof d.input?.hint === 'string' ? d.input.hint : null,
    }))

    let skills = []
    if (skillCatalogSvc && typeof skillCatalogSvc.list === 'function') {
      try {
        const res = await skillCatalogSvc.list({ sessionId }, new AbortController().signal)
        skills = (res?.skills ?? []).map(s => ({
          name: String(s.name),
          description: String(s.description ?? ''),
          whenToUse: typeof s.whenToUse === 'string' ? s.whenToUse : null,
        }))
      } catch {
        skills = []
      }
    }

    const modeState = await this.readSessionModeState(sessionId, agent?.session ?? data.liveSession)
    if (!modeState.planMode.available && commands.some(c => c.name === 'plan')) {
      modeState.planMode = { ...modeState.planMode, available: true }
    }

    let permissionCatalog = null
    const effectivePresetsSvc = this.getService('permissionPresets', agent) ?? permissionPresets
    if (effectivePresetsSvc && typeof effectivePresetsSvc.catalog === 'function') {
      try {
        const cat = effectivePresetsSvc.catalog()
        permissionCatalog = {
          options: (cat?.options ?? []).map(o => ({
            value: String(o.value),
            name: String(o.name ?? o.value),
            description: typeof o.description === 'string' ? o.description : '',
          })),
          defaultPreset: String(cat?.defaultPreset ?? ''),
          currentValue: modeState.permissionPreset ?? String(cat?.defaultPreset ?? ''),
        }
      } catch {
        permissionCatalog = null
      }
    }

    return {
      commands,
      skills,
      permissionCatalog,
      planMode: modeState.planMode,
    }
  }

  /**
   * Execute a registered slash command (or built-in alias) against a session.
   */
  async executeCommand(sessionId, { line } = {}) {
    if (typeof line !== 'string' || !line.trimStart().startsWith('/')) {
      throw interactionError('Command line must start with "/"', 400)
    }
    const agent = await this.resolveOrWakeAgent(sessionId)
    const commandsSvc = this.getService('commands', agent)
    if (!commandsSvc || typeof commandsSvc.execute !== 'function') {
      throw interactionError('Slash command registry is unavailable on this host', 503)
    }

    const descriptors = typeof commandsSvc.list === 'function' ? Array.from(commandsSvc.list(agent)) : []
    const resolved = resolveSlashCommand(line, descriptors)
    if (!resolved) {
      throw interactionError(`Unknown slash command: ${line.trim().split(/\s+/)[0]}`, 404)
    }

    const execution = await commandsSvc.execute(
      agent,
      resolved.canonicalLine,
      [],
      new AbortController().signal
    )
    if (!execution) {
      throw interactionError(`Slash command did not resolve: ${resolved.canonicalLine}`, 404)
    }

    return {
      executed: true,
      commandId: String(execution.commandId),
      commandName: resolved.descriptor.name,
      result: {
        kind: execution.result.kind,
        text: execution.result.text ?? '',
      },
    }
  }

  /**
   * Switch a session's permission preset and/or plan mode.
   */
  async setSessionMode(sessionId, { permissionPreset, planMode } = {}) {
    if (permissionPreset === undefined && planMode === undefined) {
      throw interactionError('Provide permissionPreset and/or planMode', 400)
    }

    const agent = await this.resolveOrWakeAgent(sessionId)
    const permissionPresets = this.getService('permissionPresets', agent)
    const approvalSvc = this.getService('approval', agent)
    const planModeSvc = this.getService('planMode', agent)
    const commandsSvc = this.getService('commands', agent)

    if (permissionPreset !== undefined) {
      const target = String(permissionPreset).trim()
      if (!target) throw interactionError('permissionPreset must not be empty', 400)
      if (permissionPresets && typeof permissionPresets.set === 'function') {
        let spec
        try {
          spec = typeof permissionPresets.resolve === 'function'
            ? permissionPresets.resolve(target)
            : undefined
        } catch (err) {
          throw interactionError(err instanceof Error ? err.message : String(err), 400)
        }
        if (spec?.approval && approvalSvc && typeof approvalSvc.setPolicy === 'function') {
          approvalSvc.setPolicy(agent, spec.approval)
        }
        try {
          permissionPresets.set(agent.session, target)
        } catch (err) {
          throw interactionError(err instanceof Error ? err.message : String(err), 400)
        }
      } else if (commandsSvc && typeof commandsSvc.execute === 'function') {
        const exec = await commandsSvc.execute(agent, `/permission ${target}`, [], new AbortController().signal)
        if (!exec || exec.result?.kind === 'error') {
          throw interactionError(exec?.result?.text || 'Permission preset command is unavailable', 400)
        }
      } else {
        throw interactionError('Permission presets service is unavailable on this host', 503)
      }
    }

    let planOutcome
    if (planMode !== undefined) {
      if (typeof planMode !== 'boolean') {
        throw interactionError('planMode must be a boolean', 400)
      }
      if (planModeSvc && typeof planModeSvc.set === 'function') {
        planOutcome = planModeSvc.set(agent, planMode)
      } else if (commandsSvc && typeof commandsSvc.execute === 'function') {
        const cmdLine = planMode ? '/plan' : '/plan off'
        const exec = await commandsSvc.execute(agent, cmdLine, [], new AbortController().signal)
        if (!exec || exec.result?.kind === 'error') {
          throw interactionError(exec?.result?.text || 'Plan mode command is unavailable', 400)
        }
        planOutcome = 'committed'
      } else {
        throw interactionError('Plan mode service is unavailable on this host', 503)
      }
    }

    const updated = await this.readSessionModeState(sessionId, agent.session)
    return {
      ...updated,
      ...(planOutcome ? { planOutcome } : {}),
    }
  }

  /**
   * Send a user prompt (queue or steer) to a session, auto-dispatching registered slash commands.
   */
  async sendPrompt(sessionId, { text, mode = 'queue', requestId } = {}) {
    if (typeof text !== 'string' || text.trim() === '') {
      const err = new Error('Prompt text must not be empty')
      err.statusCode = 400
      throw err
    }

    const reqId = requestId || `mob-req-${randomUUID()}`
    if (parseSlashInput(text)) {
      let candidateAgent = this.getService('agents')?.get?.(sessionId)
      if (!candidateAgent) {
        candidateAgent = await this.resolveOrWakeAgent(sessionId).catch(() => null)
      }
      const commandsSvc = this.getService('commands', candidateAgent)
      if (candidateAgent && commandsSvc && typeof commandsSvc.list === 'function') {
        const descriptors = Array.from(commandsSvc.list(candidateAgent))
        if (resolveSlashCommand(text, descriptors)) {
          const command = await this.executeCommand(sessionId, { line: text.trim() })
          return { accepted: true, requestId: reqId, command }
        }
      }
    }

    const normalizedMode = mode === 'steer' ? 'steer' : 'queue'
    const sessionController = this.getService('sessionController')

    if (sessionController && typeof sessionController.prompt === 'function') {
      await sessionController.prompt({
        requestId: reqId,
        sessionId,
        mode: normalizedMode,
        content: [{ type: 'text', text: text.trim() }],
      }, new AbortController().signal)
      return { accepted: true, requestId: reqId }
    }

    const agents = this.getService('agents')
    let agent = agents?.get?.(sessionId)
    if (!agent && agents && typeof agents.resume === 'function') {
      const handle = await agents.resume({ sessionId })
      agent = handle?.agent ?? agents.get(sessionId)
    }
    if (!agent) {
      const err = new Error(`Session "${sessionId}" not found or cannot be resumed`)
      err.statusCode = 404
      throw err
    }

    const message = {
      id: `msg-${randomUUID()}`,
      role: 'user',
      content: [{ type: 'text', text: text.trim() }],
      source: { kind: 'user', rpcId: reqId },
    }
    if (normalizedMode === 'steer' && typeof agent.steer === 'function') {
      agent.steer(message)
    } else if (typeof agent.followup === 'function') {
      agent.followup(message)
    } else {
      throw new Error('Agent does not support followup/steer')
    }
    return { accepted: true, requestId: reqId }
  }

  /**
   * Cancel the active turn on a session.
   */
  async cancelSession(sessionId) {
    const sessionController = this.getService('sessionController')
    if (sessionController && typeof sessionController.cancel === 'function') {
      await sessionController.cancel({ sessionId })
      return { accepted: true }
    }

    const agents = this.getService('agents')
    const agent = agents?.get?.(sessionId)
    if (agent && typeof agent.cancel === 'function') {
      agent.cancel({ kind: 'user' })
      return { accepted: true }
    }

    return { accepted: false }
  }

  /**
   * Resolve a pending approval request for a session.
   */
  async decideApproval(sessionId, { approvalId, decision } = {}) {
    if (decision !== 'allowed-once' && decision !== 'rejected') {
      const err = new Error('decision must be "allowed-once" or "rejected"')
      err.statusCode = 400
      throw err
    }
    const sessionMap = this.pendingApprovals.get(sessionId)
    const entry = approvalId
      ? sessionMap?.get(approvalId)
      : sessionMap?.values().next().value
    if (!entry) {
      const err = new Error('Pending approval not found')
      err.statusCode = 404
      throw err
    }
    entry.resolve(decision)
    return { accepted: true, approvalId: entry.id, decision }
  }

  /**
   * Answer a pending user question for a session.
   */
  async answerQuestion(sessionId, { callId, answers } = {}) {
    if (typeof callId !== 'string' || !callId || !Array.isArray(answers)) {
      const err = new Error('callId and answers array are required')
      err.statusCode = 400
      throw err
    }

    const sessionMap = this.pendingQuestions.get(sessionId)
    const pending = sessionMap?.get(callId)
    if (pending && typeof pending.resolve === 'function') {
      pending.resolve({ answers: validateAnswers(pending.questions, answers) })
      return { accepted: true, callId }
    }

    const question = this.getPendingQuestionsForSession(sessionId).find(item => item.callId === callId)
    if (!question) throw interactionError('Pending question not found or already settled', 404)
    if (question.state !== 'continued') throw interactionError('Question is no longer available to this answerer', 409)
    const validated = validateAnswers(question.questions, answers)

    const agents = this.getService('agents')
    const sessionController = this.getService('sessionController')
    let agent = agents?.get?.(sessionId)
    if (!agent && sessionController && typeof sessionController.resolveAgent === 'function') {
      const resolved = await sessionController.resolveAgent(sessionId)
      if (resolved && 'agent' in resolved) {
        agent = resolved.agent
      }
    }
    const userQuestions = this.getService('userQuestions', agent)
    if (userQuestions && typeof userQuestions.answer === 'function' && agent) {
      const ok = await userQuestions.answer(agent, callId, { answers: validated })
      if (!ok) throw interactionError('Question has already settled; refresh before answering', 409)
      return { accepted: true, callId }
    }
    throw interactionError('Question answer service is unavailable for this session', 409)
  }
}

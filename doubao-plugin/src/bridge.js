import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AcpClient, AcpClientError } from './acp-client.js'

const PERMISSION_OPTIONS = [
  { value: 'default', name: 'Default', description: 'Ask before sensitive operations' },
  { value: 'auto', name: 'Auto', description: 'Ask only for risky operations' },
  { value: 'plan', name: 'Plan', description: 'Inspect before making changes' },
  { value: 'danger-full-access', name: 'Full access', description: 'Allow all operations' },
]

const MODE_ALIASES = {
  default: ['default', 'ask_always', 'ask'],
  ask_always: ['ask_always', 'default'],
  auto: ['auto', 'ask_risky'],
  ask_risky: ['ask_risky', 'auto'],
  plan: ['plan'],
  bypassPermissions: ['bypass_permissions', 'bypassPermissions', 'full_access', 'always_allow', 'danger-full-access'],
  'danger-full-access': ['bypass_permissions', 'bypassPermissions', 'full_access', 'always_allow'],
  always_allow: ['always_allow', 'bypass_permissions', 'bypassPermissions', 'full_access'],
}

const PERMISSION_CANCELLED = { outcome: { outcome: 'cancelled' } }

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

/** Chats opened without a project often live in temp dirs or timestamped scratch folders. */
function isEphemeralWorkspace(cwd) {
  const raw = String(cwd ?? '').trim()
  if (!raw) return true
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  const leaf = normalized.split('/').pop() || ''
  if (GENERATED_WORKSPACE_DIR.test(leaf)) return true
  if (/^doubao-(?:probe|e2e|scratch|tmp|session)/i.test(leaf)) return true
  return /(?:^|\/)(?:tmp|temp|var\/folders)(?:\/|$)/i.test(normalized)
}

function workspaceGroupTitle(cwd) {
  const raw = String(cwd ?? '').trim()
  return raw ? (raw.split(/[\\/]/).filter(Boolean).pop() || raw) : 'Ungrouped'
}

function firstUserMessageText(state) {
  const item = state?.items?.find((entry) => entry.kind === 'user_message' && String(entry.text ?? '').trim())
  return item ? String(item.text) : ''
}

function concreteTitle(rawTitle, state) {
  const title = String(rawTitle ?? '').trim()
  if (!isGenericTitle(title)) return title
  const firstLine = firstUserMessageText(state).split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
  if (firstLine && !isGenericTitle(firstLine)) return firstLine.slice(0, 80)
  return '未命名会话'
}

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

function parseTimestamp(value) {
  if (value === undefined || value === null || value === '') return 0
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0
  const numeric = Number(value)
  if (Number.isFinite(numeric)) return numeric > 0 ? numeric : 0
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function timestampOf(update) {
  const raw = update?.timestamp ?? update?._meta?.timestamp ?? update?._meta?.['doubao.ai/timestamp']
  return parseTimestamp(raw) || Date.now()
}

function normalizeToolStatus(status, fallback = 'running') {
  const value = String(status ?? '').trim().toLowerCase()
  if (!value) return fallback
  if (value === 'pending' || value === 'in_progress' || value === 'running') return 'running'
  if (value === 'completed' || value === 'complete' || value === 'done') return 'completed'
  if (value === 'failed' || value === 'error') return 'failed'
  return value
}

/**
 * Doubao merges plan mode into the mode list (`default`, `auto`, `bypass_permissions`, `plan`)
 * while the mobile UI keeps "permission preset" and "plan mode" as two independent controls.
 * While plan is active, keep reporting the previous permission mode so both labels stay coherent.
 */
function permissionPresetFor(state) {
  const current = String(state?.currentModeId ?? '')
  if (!current) return null
  if (current === 'plan') return state.lastNonPlanModeId || 'default'
  return current
}

function resolveModeId(desired, modes) {
  const requested = String(desired ?? '').trim()
  if (!requested) return ''
  const available = Array.isArray(modes) ? modes.map((mode) => String(mode.id ?? '')) : []
  if (!available.length) return requested
  if (available.includes(requested)) return requested
  const aliases = MODE_ALIASES[requested] ?? [requested]
  for (const candidate of aliases) {
    if (available.includes(candidate)) return candidate
  }
  throw new AcpClientError(
    `Doubao mode "${requested}" is not available for this session (available: ${available.join(', ')})`,
    { status: 400 },
  )
}

function normalizeIndexEntry(entry) {
  return {
    sessionId: String(entry?.sessionId ?? ''),
    cwd: String(entry?.cwd ?? ''),
    title: String(entry?.title ?? 'New Session'),
    createdAt: parseTimestamp(entry?.createdAt),
    updatedAt: parseTimestamp(entry?.updatedAt),
    currentModeId: String(entry?.currentModeId ?? ''),
  }
}

class SessionIndex {
  constructor(filePath) {
    this.filePath = filePath ? String(filePath) : ''
    this.entries = new Map()
    this.load()
  }

  load() {
    if (!this.filePath) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      const list = Array.isArray(parsed?.sessions) ? parsed.sessions : Array.isArray(parsed) ? parsed : []
      for (const entry of list) {
        const normalized = normalizeIndexEntry(entry)
        if (normalized.sessionId) this.entries.set(normalized.sessionId, normalized)
      }
    } catch {
      // Missing or corrupt cache is rebuilt from ACP session/list.
    }
  }

  get(sessionId) {
    return this.entries.get(String(sessionId ?? ''))
  }

  list() {
    return [...this.entries.values()]
  }

  upsert(patch) {
    const sessionId = String(patch?.sessionId ?? '')
    if (!sessionId) return null
    const existing = this.entries.get(sessionId) ?? { sessionId, createdAt: Date.now(), updatedAt: Date.now() }
    const entry = normalizeIndexEntry({ ...existing, ...patch, sessionId })
    if (!entry.createdAt) entry.createdAt = Date.now()
    if (!entry.updatedAt) entry.updatedAt = entry.createdAt
    this.entries.set(sessionId, entry)
    this.save()
    return entry
  }

  /** Batch updates so a project refresh performs one cache-file rewrite instead of one per session. */
  upsertMany(patches) {
    let changed = false
    for (const patch of patches ?? []) {
      const sessionId = String(patch?.sessionId ?? '')
      if (!sessionId) continue
      const existing = this.entries.get(sessionId) ?? { sessionId, createdAt: Date.now(), updatedAt: Date.now() }
      const entry = normalizeIndexEntry({ ...existing, ...patch, sessionId })
      if (!entry.createdAt) entry.createdAt = Date.now()
      if (!entry.updatedAt) entry.updatedAt = entry.createdAt
      this.entries.set(sessionId, entry)
      changed = true
    }
    if (changed) this.save()
  }

  save() {
    if (!this.filePath) return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
      const tmp = `${this.filePath}.tmp-${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: this.list() }, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
      try {
        fs.chmodSync(this.filePath, 0o600)
      } catch {
        // Windows has no POSIX mode bits; ignore.
      }
    } catch {
      // The cache is best effort and must never fail an API call.
    }
  }
}

class DoubaoRuntime {
  constructor({ onExit, ...clientOptions }) {
    this.exited = false
    this.started = false
    this.starting = null
    this.initializeResult = null
    this.client = new AcpClient({
      ...clientOptions,
      onExit: (code, signal, err) => {
        this.exited = true
        this.started = false
        this.starting = null
        try {
          onExit?.(code, signal, err)
        } catch {
          // ignore
        }
      },
    })
  }

  async start() {
    if (this.started) return this
    if (!this.starting) {
      this.starting = this.client.initialize()
        .then((result) => {
          this.initializeResult = result
          this.started = true
          return this
        })
        .catch(async (err) => {
          this.starting = null
          await this.client.close().catch(() => {})
          throw err
        })
    }
    return this.starting
  }
}

function newState(sessionId, now = Date.now()) {
  return {
    sessionId,
    title: 'New Session',
    cwd: '',
    createdAt: now,
    updatedAt: now,
    running: false,
    loaded: false,
    replayLoaded: false,
    loading: null,
    ignoreReplay: false,
    runtime: null,
    seq: -1,
    items: [],
    pendingApprovals: new Map(),
    pendingQuestions: new Map(),
    queued: [],
    activeEntry: null,
    pumping: false,
    commands: [],
    modes: [],
    currentModeId: '',
    lastNonPlanModeId: '',
    configOptions: [],
    planEntries: [],
    activeStream: null,
    activeAssistantId: null,
    assistantSeq: 0,
    idleTimer: null,
  }
}

function publicApproval(entry) {
  return {
    id: entry.id,
    toolName: entry.toolName,
    callId: entry.callId || null,
    reason: entry.reason || null,
    displayReason: entry.displayReason ?? {},
    arguments: entry.arguments,
    createdAt: entry.createdAt,
  }
}

function publicQuestion(entry) {
  return {
    callId: entry.callId,
    questions: entry.questions,
    createdAt: entry.createdAt,
    state: entry.state,
  }
}

function desiredPermissionKind(decision) {
  const value = String(decision ?? '').trim().toLowerCase()
  if (!value) return 'allow_once'
  if (/reject.*always|deny.*always/.test(value)) return 'reject_always'
  if (/reject|deny|denied|decline/.test(value)) return 'reject_once'
  if (/always|allowall|allow-all/.test(value)) return 'allow_always'
  return 'allow_once'
}

function pickPermissionOption(options, decision) {
  const wanted = desiredPermissionKind(decision)
  const matchesKind = (option) => {
    const kind = String(option?.kind ?? '').trim().toLowerCase()
    if (!kind) return false
    if (wanted === 'allow_once') return kind === 'allow_once' || kind === 'allow' || kind === 'allowonce'
    if (wanted === 'allow_always') return kind === 'allow_always' || kind === 'allowalways'
    if (wanted === 'reject_once') return kind === 'reject_once' || kind === 'reject' || kind === 'deny' || kind === 'rejectonce'
    return kind === 'reject_always' || kind === 'rejectalways'
  }
  const byKind = options.find(matchesKind)
  if (byKind) return byKind
  const labelPattern = wanted.startsWith('allow') ? /allow|approve|yes|允许|同意/i : /reject|deny|no|拒绝|取消/i
  return options.find((option) => labelPattern.test(String(option?.name ?? option?.optionId ?? ''))) ?? null
}

function propertyOptions(property) {
  const enumValues = Array.isArray(property?.enum) ? property.enum : []
  if (enumValues.length) {
    return enumValues.map((value) => ({ label: String(value), description: '' }))
  }
  const variants = Array.isArray(property?.oneOf) ? property.oneOf : Array.isArray(property?.anyOf) ? property.anyOf : []
  return variants
    .map((variant) => ({
      label: String(variant?.title ?? variant?.const ?? variant?.enum?.[0] ?? ''),
      description: String(variant?.description ?? ''),
    }))
    .filter((option) => option.label)
}

/**
 * Bridges Doubao CLI ACP sessions into the existing AiDevMob DSH session DTOs.
 *
 * ACP is a persistent bidirectional stdio protocol, so each session owns its own
 * `doubao acp serve` runtime (lazily started, resumed via `session/load`). Notifications are
 * projected into the same timeline item shape consumed by the Android Agent tab.
 */
export class DoubaoMobBridge {
  constructor({
    command = 'doubao',
    args = ['acp', 'serve'],
    env = process.env,
    cwd = process.cwd(),
    sessionIndexPath = path.join(os.homedir(), '.aidevmob', 'doubao-sessions.json'),
    idleMs = 5 * 60 * 1000,
    permissionTimeoutMs = 10 * 60 * 1000,
    requestTimeoutMs = 60000,
    listCacheMs = 2000,
    spawnImpl = undefined,
  } = {}) {
    this.command = command
    this.args = Array.isArray(args) ? args : []
    this.env = env
    this.cwd = cwd || process.cwd()
    this.idleMs = Number.isFinite(idleMs) ? idleMs : 0
    this.permissionTimeoutMs = Number.isFinite(permissionTimeoutMs) ? permissionTimeoutMs : 0
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) ? requestTimeoutMs : 60000
    this.listCacheMs = Number.isFinite(listCacheMs) ? listCacheMs : 0
    this.spawnImpl = spawnImpl
    this.acpSessionsCache = { at: 0, value: null }
    this.acpSessionsInFlight = null
    this.index = new SessionIndex(sessionIndexPath)
    this.states = new Map()
    this.runtimes = new Set()
    this.sseListeners = new Set()
    this.listRuntime = null
    this.approvalSeq = 0
    this.questionSeq = 0
    this.timers = new Set()
  }

  stateFor(sessionId) {
    const id = String(sessionId ?? '')
    if (!this.states.has(id)) this.states.set(id, newState(id))
    return this.states.get(id)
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

  createRuntime(label) {
    const runtime = new DoubaoRuntime({
      command: this.command,
      args: this.args,
      env: this.env,
      cwd: this.cwd,
      spawnImpl: this.spawnImpl ?? undefined,
      requestTimeoutMs: this.requestTimeoutMs,
      onNotification: (message) => this.handleNotification(message),
      onRequest: (message) => this.handleRequest(message),
      onExit: () => {
        this.runtimes.delete(runtime)
        if (this.listRuntime === runtime) this.listRuntime = null
        void label
      },
    })
    this.runtimes.add(runtime)
    return runtime
  }

  async ensureListRuntime() {
    if (this.listRuntime && !this.listRuntime.exited) {
      return this.listRuntime.start()
    }
    const runtime = this.createRuntime('list')
    this.listRuntime = runtime
    try {
      return await runtime.start()
    } catch (err) {
      this.listRuntime = null
      this.runtimes.delete(runtime)
      throw err
    }
  }

  async ensureSessionRuntime(state) {
    if (state.runtime && !state.runtime.exited) {
      return state.runtime.start()
    }
    const runtime = this.createRuntime(`session:${state.sessionId}`)
    state.runtime = runtime
    try {
      return await runtime.start()
    } catch (err) {
      if (state.runtime === runtime) state.runtime = null
      this.runtimes.delete(runtime)
      throw err
    }
  }

  touch(state) {
    state.updatedAt = Math.max(state.updatedAt, Date.now())
    this.index.upsert({
      sessionId: state.sessionId,
      cwd: state.cwd,
      title: state.title,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      currentModeId: state.currentModeId,
    })
  }

  scheduleIdleReap(state) {
    if (!(this.idleMs > 0)) return
    if (state.idleTimer) {
      clearTimeout(state.idleTimer)
      this.timers.delete(state.idleTimer)
    }
    state.idleTimer = setTimeout(() => {
      this.timers.delete(state.idleTimer)
      state.idleTimer = null
      if (state.running || state.pumping || state.pendingApprovals.size || state.pendingQuestions.size) return
      const runtime = state.runtime
      state.runtime = null
      state.loaded = false
      if (runtime) {
        this.runtimes.delete(runtime)
        runtime.client.close().catch(() => {})
      }
    }, this.idleMs)
    state.idleTimer.unref?.()
    this.timers.add(state.idleTimer)
  }

  applySessionResult(state, result) {
    if (!result || typeof result !== 'object') return
    const modes = result.modes && typeof result.modes === 'object' ? result.modes : {}
    const available = Array.isArray(modes.availableModes)
      ? modes.availableModes
      : Array.isArray(result.availableModes)
        ? result.availableModes
        : []
    if (available.length) {
      state.modes = available
        .map((mode) => ({
          id: String(mode?.id ?? mode?.name ?? ''),
          name: asText(mode?.name ?? mode?.id),
          description: asText(mode?.description),
        }))
        .filter((mode) => mode.id)
    }
    const current = modes.currentModeId ?? result.currentModeId
    if (current) this.setCurrentMode(state, current)
    if (Array.isArray(result.configOptions)) {
      state.configOptions = result.configOptions
    }
    if (result.title) state.title = asText(result.title)
  }

  setCurrentMode(state, modeId) {
    const value = String(modeId ?? '').trim()
    if (!value) return
    state.currentModeId = value
    if (value !== 'plan') state.lastNonPlanModeId = value
  }

  async loadFromIndex(state) {
    if (state.cwd) return
    const entry = this.index.get(state.sessionId)
    if (!entry) return
    if (entry.cwd) state.cwd = entry.cwd
    if (entry.title) state.title = entry.title
    if (entry.createdAt) state.createdAt = Number(entry.createdAt)
    if (entry.updatedAt) state.updatedAt = Number(entry.updatedAt)
    if (entry.currentModeId) state.currentModeId = entry.currentModeId
  }

  async lookupSessionMetadata(sessionId) {
    try {
      const sessions = await this.fetchAcpSessions()
      const match = sessions.find((session) => String(session?.sessionId ?? session?.id ?? '') === sessionId)
      if (!match) return null
      return {
        cwd: String(match.cwd ?? ''),
        title: String(match.title ?? match.name ?? ''),
        updatedAt: parseTimestamp(match.updatedAt ?? match.updated_at),
      }
    } catch {
      return null
    }
  }

  async ensureLoaded(state) {
    if (state.loaded && state.runtime && !state.runtime.exited) return
    if (state.loading) return state.loading
    state.loading = (async () => {
      await this.loadFromIndex(state)
      if (!state.cwd) {
        const meta = await this.lookupSessionMetadata(state.sessionId)
        if (meta?.cwd) state.cwd = meta.cwd
        if (meta?.title && state.title === 'New Session') state.title = meta.title
      }
      const runtime = await this.ensureSessionRuntime(state)
      const cwd = state.cwd || this.cwd
      // Replayed notifications are only ingested on the first load. After an idle reap the
      // timeline already holds the history, so a second session/load must not duplicate it.
      const shouldIngestReplay = !state.replayLoaded
      state.ignoreReplay = !shouldIngestReplay
      try {
        const result = await runtime.client.request('session/load', {
          sessionId: state.sessionId,
          cwd,
          mcpServers: [],
        })
        this.applySessionResult(state, result)
        state.loaded = true
        state.replayLoaded = true
      } finally {
        state.ignoreReplay = false
      }
    })().finally(() => {
      state.loading = null
    })
    return state.loading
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

  ingestUpdate(sessionId, rawUpdate) {
    const update = rawUpdate?.params?.update ?? rawUpdate?.update ?? rawUpdate
    if (!update || typeof update !== 'object') return
    const kind = String(update.sessionUpdate ?? update.type ?? '')
    const state = this.stateFor(sessionId || String(update.sessionId ?? ''))
    const timestamp = timestampOf(update)

    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const thinking = kind === 'agent_thought_chunk' || update.content?.type === 'thinking'
      const messageId = String(update.messageId ?? state.activeAssistantId ?? `assistant-${state.sessionId}`)
      if (!state.activeAssistantId) state.activeAssistantId = messageId
      let item = [...state.items].reverse().find((entry) =>
        entry.kind === 'assistant_message' && entry.callId === messageId && Boolean(entry.isThinking) === thinking
      )
      const delta = asText(update.content ?? update.text)
      if (!item) {
        this.pushItem(state, {
          kind: 'assistant_message',
          role: 'assistant',
          callId: messageId,
          text: thinking ? '' : delta,
          thinking: thinking ? delta : '',
          isThinking: thinking,
          timestamp,
          isStreaming: state.running,
        })
        item = state.items[state.items.length - 1]
      } else if (thinking) {
        item.thinking = (item.thinking ?? '') + delta
        this.touchItem(state, item)
      } else {
        item.text = (item.text ?? '') + delta
        this.touchItem(state, item)
      }
      return
    }

    if (kind === 'user_message_chunk') {
      const messageId = String(update.messageId ?? 'user')
      const item = [...state.items].reverse().find((entry) => entry.kind === 'user_message' && entry.callId === messageId)
      const delta = asText(update.content ?? update.text)
      if (item) {
        item.text = (item.text ?? '') + delta
        this.touchItem(state, item)
      } else {
        this.pushItem(state, {
          kind: 'user_message',
          role: 'user',
          callId: messageId,
          text: delta,
          timestamp,
        })
      }
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.ingestToolCall(state, update, timestamp, kind === 'tool_call')
      return
    }

    if (kind === 'plan') {
      state.planEntries = Array.isArray(update.entries)
        ? update.entries.map((entry) => ({
          content: asText(entry?.content ?? ''),
          status: String(entry?.status ?? ''),
          priority: String(entry?.priority ?? ''),
        }))
        : []
      return
    }

    if (kind === 'available_commands_update') {
      const commands = update.availableCommands ?? update.commands ?? []
      if (Array.isArray(commands)) {
        state.commands = commands
          .map((command) => ({
            name: String(command.name ?? '').replace(/^\//, ''),
            aliases: Array.isArray(command.aliases) ? command.aliases.map(String) : [],
            description: asText(command.description),
            inputHint: command.input?.hint ?? command.inputHint ?? null,
          }))
          .filter((command) => command.name)
      }
      return
    }

    if (kind === 'mode_update') {
      state.modes = Array.isArray(update.availableModes)
        ? update.availableModes
          .map((mode) => ({
            id: String(mode?.id ?? mode?.name ?? ''),
            name: asText(mode?.name ?? mode?.id),
            description: asText(mode?.description),
          }))
          .filter((mode) => mode.id)
        : state.modes
      return
    }

    if (kind === 'current_mode_update') {
      this.setCurrentMode(state, update.currentModeId ?? update.modeId ?? update.mode)
      this.index.upsert({ sessionId: state.sessionId, cwd: state.cwd, title: state.title, currentModeId: state.currentModeId, updatedAt: state.updatedAt })
      return
    }

    if (kind === 'session_info_update') {
      const title = asText(update.title)
      if (title && title !== state.title) {
        state.title = title
        this.index.upsert({ sessionId: state.sessionId, cwd: state.cwd, title, updatedAt: state.updatedAt })
      }
      return
    }

    if (kind === 'config_option_update') {
      state.configOptions = Array.isArray(update.configOptions) ? update.configOptions : state.configOptions
      return
    }

    // usage_update and unknown update kinds are tolerated for forward compatibility.
  }

  ingestToolCall(state, update, timestamp, isNew) {
    const callId = String(update.toolCallId ?? update.id ?? '')
    const existing = callId
      ? [...state.items].reverse().find((entry) => entry.kind === 'tool_call' && entry.callId === callId)
      : null
    const contentText = asText(update.content ?? update.rawOutput)
    const status = normalizeToolStatus(update.status, isNew ? 'running' : 'completed')
    if (existing) {
      if (update.title !== undefined) existing.toolName = asText(update.title)
      if (update.rawInput !== undefined) existing.arguments = jsonText(update.rawInput)
      existing.status = status
      if (contentText) existing.resultText = contentText
      if (status === 'failed') existing.isError = true
      this.touchItem(state, existing)
      return
    }
    if (!isNew) {
      this.pushItem(state, {
        kind: 'tool_result',
        role: 'tool',
        callId,
        toolName: asText(update.title ?? update.toolName ?? ''),
        status,
        resultText: contentText,
        isError: status === 'failed',
        arguments: jsonText(update.rawInput ?? update.input),
        timestamp,
      })
      return
    }
    this.pushItem(state, {
      kind: 'tool_call',
      role: 'tool',
      callId,
      toolName: asText(update.title ?? update.kind ?? 'tool'),
      arguments: jsonText(update.rawInput ?? update.input),
      status,
      resultText: contentText,
      isError: status === 'failed',
      timestamp,
    })
  }

  handleNotification(message) {
    if (String(message?.method ?? '') !== 'session/update') return
    const params = message?.params ?? {}
    const sessionId = String(params.sessionId ?? '')
    if (!sessionId) return
    const state = this.stateFor(sessionId)
    if (state.ignoreReplay) return
    this.ingestUpdate(sessionId, params.update ?? params)
  }

  findActiveSessionId() {
    for (const state of this.states.values()) {
      if (state.activeEntry) return state.sessionId
    }
    const running = [...this.states.values()].filter((state) => state.running)
    return running.length === 1 ? running[0].sessionId : ''
  }

  handleRequest(message) {
    const method = String(message?.method ?? '')
    if (method === 'session/request_permission') return this.handlePermissionRequest(message)
    if (method === 'elicitation/create') return this.handleElicitationRequest(message)
    throw new AcpClientError(`unsupported ACP request: ${method}`, { code: -32601 })
  }

  handlePermissionRequest(message) {
    const params = message?.params ?? {}
    const sessionId = String(params.sessionId ?? this.findActiveSessionId())
    if (!sessionId) {
      throw new AcpClientError('session/request_permission is missing sessionId', { code: -32602 })
    }
    const state = this.stateFor(sessionId)
    const toolCall = params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {}
    const callId = String(toolCall.toolCallId ?? toolCall.id ?? '')
    const rawOptions = Array.isArray(params.options) ? params.options : []
    const approvalId = `perm-${callId || 'tool'}-${++this.approvalSeq}`
    return new Promise((resolve) => {
      const entry = {
        id: approvalId,
        toolName: asText(toolCall.title ?? toolCall.kind ?? 'tool'),
        callId,
        reason: asText(params.reason ?? toolCall.title ?? ''),
        displayReason: {},
        arguments: jsonText(toolCall.rawInput ?? toolCall.input ?? toolCall).slice(0, 2000),
        createdAt: Date.now(),
        rawOptions,
        resolveDecision: resolve,
      }
      state.pendingApprovals.set(approvalId, entry)
      if (this.permissionTimeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!state.pendingApprovals.has(approvalId)) return
          state.pendingApprovals.delete(approvalId)
          entry.resolveDecision(PERMISSION_CANCELLED)
          try {
            state.runtime?.client.notify('session/cancel', { sessionId })
          } catch {
            // runtime may already be gone
          }
          this.emit({ type: 'approval-resolved', sessionId, approvalId })
        }, this.permissionTimeoutMs)
        entry.timer.unref?.()
        this.timers.add(entry.timer)
      }
      this.emit({ type: 'approval', sessionId, approvalId })
    })
  }

  handleElicitationRequest(message) {
    const params = message?.params ?? {}
    const sessionId = String(params.sessionId ?? this.findActiveSessionId())
    if (!sessionId) {
      throw new AcpClientError('elicitation/create is missing sessionId', { code: -32602 })
    }
    const state = this.stateFor(sessionId)
    const schema = params.requestedSchema && typeof params.requestedSchema === 'object' ? params.requestedSchema : {}
    const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {}
    const keys = Object.keys(properties)
    const questions = keys.length
      ? keys.map((key) => {
        const property = properties[key] ?? {}
        const options = propertyOptions(property)
        return {
          id: key,
          header: String(property.title ?? key),
          question: String(property.description ?? params.message ?? key),
          detail: '',
          multiSelect: property.type === 'array',
          options,
        }
      })
      : [{
        id: 'response',
        header: 'Doubao',
        question: String(params.message ?? 'Doubao needs your input'),
        detail: '',
        multiSelect: false,
        options: [],
      }]
    const callId = `elicit-${++this.questionSeq}`
    return new Promise((resolve) => {
      const entry = {
        callId,
        questions,
        createdAt: Date.now(),
        state: 'open',
        resolveDecision: resolve,
        schema,
        keys: keys.length ? keys : ['response'],
      }
      state.pendingQuestions.set(callId, entry)
      this.emit({ type: 'question', sessionId, callId })
    })
  }

  resolvePendingApprovals(state, result) {
    for (const entry of [...state.pendingApprovals.values()]) {
      if (entry.timer) {
        clearTimeout(entry.timer)
        this.timers.delete(entry.timer)
      }
      state.pendingApprovals.delete(entry.id)
      entry.resolveDecision(result)
    }
  }

  resolvePendingQuestions(state, result) {
    for (const entry of [...state.pendingQuestions.values()]) {
      state.pendingQuestions.delete(entry.callId)
      entry.resolveDecision(result)
    }
  }

  invalidateSessionListCache() {
    this.acpSessionsCache = { at: 0, value: null }
  }

  async fetchAcpSessions({ force = false } = {}) {
    if (!force && this.acpSessionsCache.value && Date.now() - this.acpSessionsCache.at < this.listCacheMs) {
      return this.acpSessionsCache.value
    }
    if (this.acpSessionsInFlight) return this.acpSessionsInFlight
    const request = (async () => {
      const runtime = await this.ensureListRuntime()
      const all = []
      let cursor
      for (let page = 0; page < 50; page += 1) {
        const result = await runtime.client.request('session/list', cursor ? { cursor } : {})
        const sessions = Array.isArray(result?.sessions) ? result.sessions : []
        all.push(...sessions)
        cursor = result?.nextCursor ?? result?.next_cursor
        if (!cursor) break
      }
      this.acpSessionsCache = { at: Date.now(), value: all }
      return all
    })().finally(() => {
      this.acpSessionsInFlight = null
    })
    this.acpSessionsInFlight = request
    return request
  }

  async listProjects() {
    let acpSessions = []
    try {
      acpSessions = await this.fetchAcpSessions()
      delete this.lastListError
    } catch (err) {
      // session/list may be unsupported or the CLI may not be logged in yet. The local index
      // still keeps sessions created through this bridge visible.
      this.lastListError = err instanceof Error ? err.message : String(err)
    }

    const merged = new Map()
    for (const entry of this.index.list()) {
      merged.set(entry.sessionId, { ...entry })
    }
    const dirty = new Map()
    for (const session of acpSessions) {
      const sessionId = String(session?.sessionId ?? session?.id ?? '')
      if (!sessionId) continue
      const existing = merged.get(sessionId) ?? this.index.get(sessionId) ?? {}
      const sourceUpdated = parseTimestamp(session.updatedAt ?? session.updated_at)
      const updatedAt = sourceUpdated || parseTimestamp(existing.updatedAt) || Date.now()
      const createdAt = parseTimestamp(session.createdAt ?? session.created_at)
        || parseTimestamp(existing.createdAt)
        || updatedAt
      const next = {
        sessionId,
        cwd: String(session.cwd ?? existing.cwd ?? ''),
        title: String(session.title ?? session.name ?? existing.title ?? 'Session'),
        createdAt,
        updatedAt,
        currentModeId: String(existing.currentModeId ?? ''),
      }
      merged.set(sessionId, next)
      const state = this.states.get(sessionId)
      if (state) {
        if (!state.cwd && next.cwd) state.cwd = next.cwd
        if (!isGenericTitle(next.title) && state.title !== next.title) {
          state.title = next.title
        }
      }
      const indexed = this.index.get(sessionId)
      if (!indexed || indexed.cwd !== next.cwd || indexed.title !== next.title || indexed.updatedAt !== next.updatedAt) {
        dirty.set(sessionId, next)
      }
    }
    for (const [sessionId, state] of this.states) {
      if (!merged.has(sessionId)) {
        merged.set(sessionId, {
          sessionId,
          cwd: state.cwd,
          title: state.title,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          currentModeId: state.currentModeId,
        })
      }
    }

    const grouped = new Map()
    for (const entry of merged.values()) {
      const cwd = entry.cwd || ''
      const groupId = cwd || '__ungrouped__'
      const state = this.states.get(entry.sessionId)
      const title = state?.title && !isGenericTitle(state.title)
        ? state.title
        : concreteTitle(entry.title, state)
      if (!grouped.has(groupId)) {
        grouped.set(groupId, {
          id: groupId,
          title: isEphemeralWorkspace(cwd)
            ? concreteTitle(title, state)
            : workspaceGroupTitle(cwd),
          path: cwd,
          sessions: [],
        })
      }
      const lastText = state ? ([...state.items].reverse().find((item) => item.text)?.text ?? '') : ''
      grouped.get(groupId).sessions.push({
        sessionId: entry.sessionId,
        workspaceId: groupId,
        title,
        cwd,
        createdAt: Number(entry.createdAt) || 0,
        updatedAt: Math.max(Number(entry.updatedAt) || 0, state?.updatedAt ?? 0),
        running: Boolean(state?.running),
        pendingApprovalCount: state?.pendingApprovals.size ?? 0,
        pendingQuestionCount: state?.pendingQuestions.size ?? 0,
        lastMessagePreview: String(lastText).slice(0, 200),
      })
    }

    const projects = [...grouped.values()]
    for (const project of projects) {
      project.sessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    }
    projects.sort((a, b) => {
      const aTime = Math.max(0, ...a.sessions.map((session) => session.updatedAt ?? 0))
      const bTime = Math.max(0, ...b.sessions.map((session) => session.updatedAt ?? 0))
      return bTime - aTime
    })
    this.index.upsertMany([...dirty.values()])
    return { projects }
  }

  async getSessionDetail(sessionId, afterSeq = -1) {
    const state = this.stateFor(sessionId)
    await this.ensureLoaded(state)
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
        permissionPreset: permissionPresetFor(state),
        planMode: {
          available: state.modes.length === 0 || state.modes.some((mode) => mode.id === 'plan'),
          active: state.currentModeId === 'plan',
          pending: false,
        },
      },
      items,
      // Streaming chunks are already emitted as timeline items and the Android client polls the
      // detail endpoint, so a separate activeStream snapshot would render the reply twice.
      activeStream: null,
      queue: state.queued.map((item) => ({ ...item })),
      pendingApprovals: [...state.pendingApprovals.values()].map(publicApproval),
      pendingQuestions: [...state.pendingQuestions.values()].map(publicQuestion),
    }
  }

  resolveCwd(cwd) {
    const value = String(cwd ?? '').trim()
    if (!value) return path.resolve(this.cwd)
    // Keep already-absolute paths intact, including Windows drive/UNC paths when the bridge runs
    // on a POSIX host (for example when replaying Windows-captured sessions in tests).
    if (path.isAbsolute(value) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)) return value
    return path.resolve(this.cwd, value)
  }

  async createSession({ cwd, prompt } = {}) {
    const workingDir = this.resolveCwd(cwd)
    const runtime = this.createRuntime('new-session')
    let sessionId = ''
    try {
      await runtime.start()
      const result = await runtime.client.request('session/new', { cwd: workingDir, mcpServers: [] })
      sessionId = String(result?.sessionId ?? '')
      if (!sessionId) throw new AcpClientError('Doubao did not return a sessionId')
      const state = this.stateFor(sessionId)
      state.runtime = runtime
      state.cwd = workingDir
      state.loaded = true
      state.replayLoaded = true
      state.createdAt = Date.now()
      state.updatedAt = Date.now()
      state.title = 'New Session'
      this.applySessionResult(state, result)
      this.touch(state)
      this.invalidateSessionListCache()
    } catch (err) {
      this.runtimes.delete(runtime)
      await runtime.client.close().catch(() => {})
      throw err
    }
    if (prompt) await this.sendPrompt(sessionId, { text: prompt, mode: 'queue' })
    return { sessionId }
  }

  async sendPrompt(sessionId, { text, mode = 'queue' } = {}) {
    const promptText = String(text ?? '')
    if (!promptText.trim()) throw new Error('prompt text is required')
    this.invalidateSessionListCache()
    const state = this.stateFor(sessionId)
    const normalizedMode = mode === 'steer' ? 'queue' : mode === 'queue' ? 'queue' : mode
    const item = { id: `q-${Date.now()}-${state.queued.length + 1}`, mode: normalizedMode, text: promptText }
    const wasRunning = state.running || state.pumping
    if (wasRunning) {
      state.queued.push(item)
      this.emit({ type: 'queue', sessionId })
      return { queued: true, pending: true, stopReason: null }
    }
    const entry = { item }
    entry.done = new Promise((resolve) => {
      entry.resolve = resolve
      entry.markDone = resolve
    })
    state.queued.push(item)
    state.pendingEntries = state.pendingEntries ?? new Map()
    state.pendingEntries.set(item.id, entry)
    state.running = true
    this.pumpPrompts(state)
    const result = await entry.done
    return result
  }

  pumpPrompts(state) {
    if (state.pumping) return
    state.pumping = true
    ;(async () => {
      try {
        while (state.queued.length) {
          const item = state.queued.shift()
          const entry = state.pendingEntries?.get(item.id)
          state.activeEntry = entry ?? null
          state.running = true
          state.activeAssistantId = `assistant-${++state.assistantSeq}`
          let result
          try {
            await this.ensureLoaded(state)
            const runtime = state.runtime
            // Doubao does not emit user_message_chunk for live prompts (only when replaying via
            // session/load), so record the outgoing prompt ourselves after any replay is ingested.
            this.pushItem(state, {
              kind: 'user_message',
              role: 'user',
              callId: `local-${item.id}`,
              text: item.text,
              timestamp: Date.now(),
            })
            const response = await runtime.client.request('session/prompt', {
              sessionId: state.sessionId,
              prompt: [{ type: 'text', text: item.text }],
            }, { timeoutMs: 0 })
            result = { queued: true, stopReason: String(response?.stopReason ?? 'end_turn') }
          } catch (err) {
            result = {
              queued: true,
              stopReason: 'error',
              error: err instanceof Error ? err.message : String(err),
            }
          }
          state.running = false
          state.activeEntry = null
          state.activeStream = null
          state.activeAssistantId = null
          this.touch(state)
          if (entry) {
            state.pendingEntries.delete(item.id)
            entry.resolve(result)
          }
          if (state.queued.length === 0) this.scheduleIdleReap(state)
        }
      } finally {
        state.pumping = false
        state.running = false
        state.activeEntry = null
        state.activeStream = null
        state.activeAssistantId = null
      }
    })()
  }

  async cancelSession(sessionId) {
    const state = this.stateFor(sessionId)
    state.queued = []
    this.resolvePendingApprovals(state, PERMISSION_CANCELLED)
    this.resolvePendingQuestions(state, { action: 'cancel' })
    const runtime = state.runtime
    const active = state.activeEntry
    if (runtime && !runtime.exited) {
      try {
        runtime.client.notify('session/cancel', { sessionId })
      } catch {
        // ignore
      }
    }
    if (active) {
      const settled = await Promise.race([
        active.done.then(() => true),
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 3000)
          timer.unref?.()
        }),
      ])
      if (!settled && state.activeEntry === active) {
        // The turn did not settle after session/cancel (for example a hung child). Reap the
        // runtime so the bridge never stays permanently busy.
        state.runtime = null
        state.loaded = false
        if (runtime) {
          this.runtimes.delete(runtime)
          await runtime.client.close().catch(() => {})
        }
        state.activeEntry = null
        state.running = false
        state.pumping = false
        state.activeStream = null
        state.activeAssistantId = null
        active.resolve?.({ queued: true, stopReason: 'cancelled' })
      }
    }
    state.running = false
    state.activeStream = null
    return { cancelled: true }
  }

  async decideApproval(sessionId, { approvalId, decision } = {}) {
    const state = this.stateFor(sessionId)
    const key = String(approvalId ?? '')
    const entry = state.pendingApprovals.get(key)
    if (!entry) throw new AcpClientError('approval request not found or already resolved', { status: 404 })
    const rawOptions = entry.rawOptions ?? []
    const option = pickPermissionOption(rawOptions, decision)
    const result = option
      ? { outcome: { outcome: 'selected', optionId: String(option.optionId ?? option.id ?? '') } }
      : PERMISSION_CANCELLED
    if (entry.timer) {
      clearTimeout(entry.timer)
      this.timers.delete(entry.timer)
    }
    state.pendingApprovals.delete(key)
    entry.resolveDecision(result)
    this.emit({ type: 'approval-resolved', sessionId, approvalId: key })
    return { decided: true }
  }

  async answerQuestion(sessionId, { callId, answers } = {}) {
    const state = this.stateFor(sessionId)
    const key = String(callId ?? '')
    const entry = state.pendingQuestions.get(key)
    if (!entry) throw new AcpClientError('question request not found or already answered', { status: 404 })
    const list = Array.isArray(answers) ? answers : []
    const content = {}
    entry.keys.forEach((field, index) => {
      const answer = list[index] ?? {}
      const selected = Array.isArray(answer.selected) ? answer.selected.map(String) : []
      const custom = String(answer.custom ?? '').trim()
      const property = entry.schema?.properties?.[field]
      if (property?.type === 'boolean') {
        const raw = selected[0] ?? custom
        content[field] = /^(true|yes|1|是|同意)$/i.test(String(raw ?? '').trim())
      } else if (property?.type === 'array' || selected.length > 1) {
        content[field] = custom ? [...selected, custom] : selected
      } else if (selected.length) {
        content[field] = selected[0]
      } else if (custom) {
        content[field] = ['number', 'integer'].includes(property?.type) && !Number.isNaN(Number(custom)) ? Number(custom) : custom
      } else {
        content[field] = ''
      }
    })
    state.pendingQuestions.delete(key)
    entry.resolveDecision({ action: 'accept', content })
    this.emit({ type: 'question-resolved', sessionId, callId: key })
    return { answered: true }
  }

  async getSessionCapabilities(sessionId) {
    const state = this.stateFor(sessionId)
    const permissionModes = state.modes.filter((mode) => mode.id !== 'plan')
    const preset = permissionPresetFor(state) || 'default'
    return {
      commands: state.commands,
      skills: [],
      permissionCatalog: {
        options: permissionModes.length
          ? permissionModes.map((mode) => ({ value: mode.id, name: mode.name, description: mode.description ?? '' }))
          : PERMISSION_OPTIONS,
        defaultPreset: 'default',
        currentValue: preset,
      },
      planMode: {
        available: state.modes.length === 0 || state.modes.some((mode) => mode.id === 'plan'),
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
      result: { kind: 'success', text: 'Command submitted to Doubao' },
    }
  }

  async setSessionMode(sessionId, { permissionPreset, planMode } = {}) {
    const state = this.stateFor(sessionId)
    let desired = ''
    if (planMode === true) desired = 'plan'
    else if (permissionPreset !== undefined && permissionPreset !== null && String(permissionPreset).trim()) desired = String(permissionPreset).trim()
    else if (planMode === false && state.currentModeId === 'plan') desired = state.lastNonPlanModeId || 'default'
    if (desired) {
      await this.ensureLoaded(state)
      const modeId = resolveModeId(desired, state.modes)
      if (modeId) {
        const runtime = state.runtime
        await runtime.client.request('session/set_mode', { sessionId, modeId })
        this.setCurrentMode(state, modeId)
        this.index.upsert({
          sessionId: state.sessionId,
          cwd: state.cwd,
          title: state.title,
          currentModeId: modeId,
          updatedAt: state.updatedAt,
        })
      }
    }
    return {
      permissionPreset: permissionPresetFor(state),
      planMode: {
        available: state.modes.length === 0 || state.modes.some((mode) => mode.id === 'plan'),
        active: state.currentModeId === 'plan',
        pending: false,
      },
      planOutcome: 'noop',
    }
  }

  async close() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const state of this.states.values()) {
      if (state.idleTimer) clearTimeout(state.idleTimer)
      state.idleTimer = null
      this.resolvePendingApprovals(state, PERMISSION_CANCELLED)
      this.resolvePendingQuestions(state, { action: 'cancel' })
    }
    const runtimes = [...this.runtimes]
    this.runtimes.clear()
    this.listRuntime = null
    await Promise.all(runtimes.map((runtime) => runtime.client.close().catch(() => {})))
    this.sseListeners.clear()
  }
}

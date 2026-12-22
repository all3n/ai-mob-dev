export const BACKENDS = new Set(['dsh', 'workbuddy', 'doubao'])
export const AUTO_BACKEND = 'auto'

const DEFAULT_UPSTREAMS = {
  dsh: 'http://127.0.0.1:12545',
  workbuddy: 'http://127.0.0.1:12544',
  doubao: 'http://127.0.0.1:12546',
}

const DEFAULT_AUTO_PRIORITY = ['dsh', 'workbuddy', 'doubao']

function normalizeBackend(value, fieldName, { allowAuto = false } = {}) {
  const backend = String(value ?? '').trim().toLowerCase()
  if (allowAuto && backend === AUTO_BACKEND) return backend
  if (!BACKENDS.has(backend)) {
    const allowed = [...BACKENDS]
    if (allowAuto) allowed.unshift(AUTO_BACKEND)
    throw new Error(`${fieldName} must be one of: ${allowed.join(', ')}`)
  }
  return backend
}

function parseAutoPriority(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return [...DEFAULT_AUTO_PRIORITY]
  const priority = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  if (priority.length === 0) return [...DEFAULT_AUTO_PRIORITY]
  for (const backend of priority) {
    if (!BACKENDS.has(backend)) {
      throw new Error(`AGENT_AUTO_PRIORITY contains unknown backend: ${backend}`)
    }
  }
  return [...new Set(priority)]
}

function parseInteger(value, fallback, { min = 0 } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback
  const parsed = Number.parseInt(String(value), 10)
  if (!Number.isFinite(parsed) || parsed < min) return fallback
  return parsed
}

export function parseListenAddr(addr) {
  const value = String(addr ?? '127.0.0.1:12543').trim()
  const separator = value.lastIndexOf(':')
  if (separator <= 0) {
    return { host: '127.0.0.1', port: 12543 }
  }
  const port = Number.parseInt(value.slice(separator + 1), 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid listen port in ${value}`)
  }
  return { host: value.slice(0, separator), port }
}

/**
 * Load gateway settings from environment variables.
 *
 * AGENT_BACKEND selects the upstream at process level. It accepts `dsh`, `workbuddy`, `doubao`,
 * or `auto` (pick the first available backend according to AGENT_AUTO_PRIORITY). A client may
 * override it per request with the X-Agent-Backend header unless AGENT_ALLOW_BACKEND_OVERRIDE=false.
 */
export function loadConfig(env = process.env) {
  const backend = normalizeBackend(env.AGENT_BACKEND ?? 'auto', 'AGENT_BACKEND', { allowAuto: true })
  const upstreams = {
    dsh: String(env.DSH_UPSTREAM ?? DEFAULT_UPSTREAMS.dsh),
    workbuddy: String(env.WORKBUDDY_UPSTREAM ?? DEFAULT_UPSTREAMS.workbuddy),
    doubao: String(env.DOUBAO_UPSTREAM ?? DEFAULT_UPSTREAMS.doubao),
  }
  return {
    listen: String(env.AIDEVMOB_AGENT_ADDR ?? '127.0.0.1:12543'),
    backend,
    upstreams,
    autoPriority: parseAutoPriority(env.AGENT_AUTO_PRIORITY),
    token: String(env.AGENT_API_TOKEN ?? env.AIDEVMOB_API_TOKEN ?? ''),
    upstreamToken: String(env.AGENT_UPSTREAM_TOKEN ?? env.AIDEVMOB_UPSTREAM_TOKEN ?? ''),
    allowBackendOverride: String(env.AGENT_ALLOW_BACKEND_OVERRIDE ?? 'true').toLowerCase() !== 'false',
    healthCacheMs: parseInteger(env.AGENT_HEALTH_CACHE_MS, 1000),
    probeTimeoutMs: parseInteger(env.AGENT_PROBE_TIMEOUT_MS, 800, { min: 50 }),
    pidFile: String(env.AIDEVMOB_AGENT_PID_FILE ?? ''),
  }
}

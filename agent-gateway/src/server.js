import http from 'node:http'
import https from 'node:https'
import { AUTO_BACKEND, BACKENDS } from './config.js'

// The Android client and the Go gateway both speak the canonical DSH route shape. Alternative
// aliases are rewritten to it so a single upstream contract is enough for every backend.
const API_PREFIXES = ['/api/v1/dsh', '/api/v1/workbuddy', '/api/v1/doubao', '/api/v1/agent']
const CANONICAL_PREFIX = '/api/v1/dsh'
const GATEWAY_BACKENDS_SUFFIX = '/gateway/backends'
const GATEWAY_VERSION = '0.2.0'
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Agent-Backend',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })
  res.end(JSON.stringify(payload))
}

function isAuthorized(req, token) {
  if (!token) return true
  return (req.headers.authorization ?? '') === `Bearer ${token}`
}

function canonicalPath(pathname, search) {
  const prefix = API_PREFIXES.find(
    (candidate) => pathname === candidate || pathname.startsWith(`${candidate}/`),
  )
  if (!prefix) return null
  const suffix = pathname.slice(prefix.length) || '/'
  return `${CANONICAL_PREFIX}${suffix}${search}`
}

function isGatewayBackendsRoute(pathname) {
  return API_PREFIXES.some((prefix) => pathname === `${prefix}${GATEWAY_BACKENDS_SUFFIX}`)
}

function probeUpstream(urlString, timeoutMs) {
  return new Promise((resolve) => {
    let target
    try {
      target = new URL(urlString)
    } catch {
      resolve({ available: false, error: 'invalid upstream address' })
      return
    }
    const transport = target.protocol === 'https:' ? https : http
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const req = transport.get(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: '/healthz',
        timeout: timeoutMs,
      },
      (upstreamRes) => {
        let body = ''
        upstreamRes.setEncoding('utf8')
        upstreamRes.on('data', (chunk) => {
          if (body.length < 4096) body += chunk
        })
        upstreamRes.on('end', () => {
          let parsed = null
          try {
            parsed = JSON.parse(body)
          } catch {
            parsed = null
          }
          const status = upstreamRes.statusCode ?? 0
          done({
            available: status >= 200 && status < 300,
            ...(parsed?.service ? { service: String(parsed.service) } : {}),
            ...(parsed?.version ? { version: String(parsed.version) } : {}),
          })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy()
      done({ available: false, error: 'timeout' })
    })
    req.on('error', (err) => {
      done({ available: false, error: err.message })
    })
  })
}

function createBackendProber(config) {
  const cacheMs = Number.isFinite(config.healthCacheMs) ? Math.max(0, config.healthCacheMs) : 1000
  const timeoutMs = Number.isFinite(config.probeTimeoutMs) ? Math.max(50, config.probeTimeoutMs) : 800
  const priority = Array.isArray(config.autoPriority) && config.autoPriority.length > 0
    ? config.autoPriority
    : [...BACKENDS]
  let cached = null
  let cachedAt = 0
  let inflight = null

  async function probeAll({ force = false } = {}) {
    if (!force && cached && Date.now() - cachedAt < cacheMs) return cached
    if (inflight) return inflight
    inflight = (async () => {
      const ids = [...BACKENDS]
      const results = await Promise.all(
        ids.map(async (id) => [id, await probeUpstream(config.upstreams[id], timeoutMs)]),
      )
      const backends = {}
      for (const [id, result] of results) {
        backends[id] = { url: config.upstreams[id], ...result }
      }
      const resolvedBackend = config.backend === AUTO_BACKEND
        ? (priority.find((id) => backends[id]?.available) ?? null)
        : config.backend
      const snapshot = { backends, resolvedBackend }
      cached = snapshot
      cachedAt = Date.now()
      return snapshot
    })().finally(() => {
      inflight = null
    })
    return inflight
  }

  return { probeAll }
}

async function buildHealthPayload(config, prober) {
  const probe = await prober.probeAll()
  return {
    status: 'ok',
    service: 'aidevmob-agent-gateway',
    version: GATEWAY_VERSION,
    backend: config.backend,
    resolvedBackend: probe.resolvedBackend,
    backendOverride: config.allowBackendOverride,
    autoPriority: Array.isArray(config.autoPriority) ? config.autoPriority : [...BACKENDS],
    upstreams: config.upstreams,
    backends: probe.backends,
  }
}

async function selectBackend(req, config, prober) {
  let value = config.backend
  const override = req.headers['x-agent-backend']
  if (override !== undefined && config.allowBackendOverride) {
    const candidate = String(override).trim().toLowerCase()
    if (candidate !== AUTO_BACKEND && !BACKENDS.has(candidate)) {
      return {
        error: `X-Agent-Backend must be one of: auto, ${[...BACKENDS].join(', ')}`,
        status: 400,
      }
    }
    value = candidate
  }
  if (value === AUTO_BACKEND) {
    const probe = await prober.probeAll()
    const priority = Array.isArray(config.autoPriority) && config.autoPriority.length > 0
      ? config.autoPriority
      : [...BACKENDS]
    const selected = priority.find((id) => probe.backends[id]?.available) ?? null
    if (!selected) {
      return {
        error: `no agent backend is available (tried: ${priority.join(', ')})`,
        status: 502,
      }
    }
    return { backend: selected }
  }
  return { backend: value }
}

function proxyRequest(req, res, config, backend) {
  let target
  try {
    target = new URL(config.upstreams[backend])
  } catch {
    writeJson(res, 502, { error: `invalid ${backend} upstream address` })
    return
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = canonicalPath(url.pathname.replace(/\/+$/, '') || '/', url.search)
  if (!path) {
    writeJson(res, 404, { error: 'agent route not found' })
    return
  }

  const headers = { ...req.headers }
  delete headers.host
  delete headers['x-agent-backend']
  if (config.upstreamToken) {
    headers.authorization = `Bearer ${config.upstreamToken}`
  }

  const transport = target.protocol === 'https:' ? https : http
  const upstreamReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      method: req.method,
      path,
      headers,
    },
    (upstreamRes) => {
      const responseHeaders = {}
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue
        responseHeaders[key] = value
      }
      responseHeaders['cache-control'] = 'no-store'
      responseHeaders['x-accel-buffering'] = 'no'
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
      upstreamRes.pipe(res)
    },
  )

  upstreamReq.on('error', (err) => {
    if (!res.headersSent) {
      writeJson(res, 502, { error: `${backend} backend unavailable: ${err.message}` })
    } else {
      res.end()
    }
  })
  req.on('aborted', () => upstreamReq.destroy())
  res.on('close', () => {
    if (!res.writableFinished) upstreamReq.destroy()
  })
  req.pipe(upstreamReq)
}

/**
 * Standalone API gateway exposing one canonical mobile API for every backend.
 */
export function createAgentGatewayServer(config) {
  const prober = createBackendProber(config)
  return http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Agent-Backend',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        })
        res.end()
        return
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = url.pathname.replace(/\/+$/, '') || '/'

      if (pathname === '/healthz') {
        if (req.method !== 'GET') {
          writeJson(res, 405, { error: 'method not allowed' })
          return
        }
        writeJson(res, 200, await buildHealthPayload(config, prober))
        return
      }

      if (!isAuthorized(req, config.token)) {
        writeJson(res, 401, { error: 'missing or invalid bearer token' })
        return
      }

      if (isGatewayBackendsRoute(pathname)) {
        if (req.method !== 'GET') {
          writeJson(res, 405, { error: 'method not allowed' })
          return
        }
        writeJson(res, 200, await buildHealthPayload(config, prober))
        return
      }

      const selection = await selectBackend(req, config, prober)
      if (selection.error) {
        writeJson(res, selection.status ?? 502, { error: selection.error })
        return
      }

      proxyRequest(req, res, config, selection.backend)
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
      } else {
        res.end()
      }
    }
  })
}

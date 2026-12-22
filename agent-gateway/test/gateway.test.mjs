import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createAgentGatewayServer } from '../src/server.js'
import { loadConfig } from '../src/config.js'

function gatewayConfig(overrides = {}) {
  return {
    listen: '127.0.0.1:0',
    backend: 'dsh',
    upstreams: { dsh: '', workbuddy: '', doubao: '' },
    autoPriority: ['dsh', 'workbuddy', 'doubao'],
    token: '',
    upstreamToken: '',
    allowBackendOverride: true,
    healthCacheMs: 0,
    probeTimeoutMs: 300,
    pidFile: '',
    ...overrides,
  }
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function startGateway(config) {
  return listen(createAgentGatewayServer(config))
}

async function fakeUpstream(handler) {
  const seen = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      handler(req, res)
    })
  })
  return { ...(await listen(server)), seen }
}

function jsonUpstream(payload) {
  return (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }
}

test('routes canonical and alias paths to the configured backend', async () => {
  const dsh = await fakeUpstream(jsonUpstream({ backend: 'dsh' }))
  const workbuddy = await fakeUpstream(jsonUpstream({ backend: 'workbuddy' }))
  const gateway = await startGateway(
    gatewayConfig({ upstreams: { dsh: dsh.url, workbuddy: workbuddy.url } }),
  )

  try {
    const canonical = await fetch(`${gateway.url}/api/v1/dsh/projects`)
    assert.equal(canonical.status, 200)
    assert.deepEqual(await canonical.json(), { backend: 'dsh' })
    assert.equal(dsh.seen[0].url, '/api/v1/dsh/projects')

    const alias = await fetch(`${gateway.url}/api/v1/agent/projects?afterSeq=3`)
    assert.equal(alias.status, 200)
    assert.deepEqual(await alias.json(), { backend: 'dsh' })
    assert.equal(dsh.seen[1].url, '/api/v1/dsh/projects?afterSeq=3')
    assert.equal(workbuddy.seen.length, 0)
  } finally {
    await gateway.close()
    await dsh.close()
    await workbuddy.close()
  }
})

test('X-Agent-Backend overrides the configured backend per request', async () => {
  const dsh = await fakeUpstream(jsonUpstream({ backend: 'dsh' }))
  const workbuddy = await fakeUpstream(jsonUpstream({ backend: 'workbuddy' }))
  const gateway = await startGateway(
    gatewayConfig({ upstreams: { dsh: dsh.url, workbuddy: workbuddy.url } }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/workbuddy/projects`, {
      headers: { 'X-Agent-Backend': 'workbuddy' },
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { backend: 'workbuddy' })
    assert.equal(dsh.seen.length, 0)
    assert.equal(workbuddy.seen[0].url, '/api/v1/dsh/projects')

    const invalid = await fetch(`${gateway.url}/api/v1/dsh/projects`, {
      headers: { 'X-Agent-Backend': 'unknown' },
    })
    assert.equal(invalid.status, 400)
  } finally {
    await gateway.close()
    await dsh.close()
    await workbuddy.close()
  }
})

test('enforces client token and injects upstream token', async () => {
  const dsh = await fakeUpstream(jsonUpstream({ ok: true }))
  const gateway = await startGateway(
    gatewayConfig({
      token: 'mob-secret',
      upstreamToken: 'upstream-secret',
      upstreams: { dsh: dsh.url, workbuddy: '' },
    }),
  )

  try {
    const unauthorized = await fetch(`${gateway.url}/api/v1/dsh/projects`)
    assert.equal(unauthorized.status, 401)

    const authorized = await fetch(`${gateway.url}/api/v1/dsh/projects`, {
      headers: { Authorization: 'Bearer mob-secret' },
    })
    assert.equal(authorized.status, 200)
    assert.equal(dsh.seen[0].headers.authorization, 'Bearer upstream-secret')

    const health = await fetch(`${gateway.url}/healthz`)
    assert.equal(health.status, 200)
    assert.equal((await health.json()).backend, 'dsh')
  } finally {
    await gateway.close()
    await dsh.close()
  }
})

test('streams SSE events without buffering', async () => {
  let releaseSecondEvent = () => {}
  const gate = new Promise((resolve) => {
    releaseSecondEvent = resolve
  })
  const dsh = await fakeUpstream((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write('data: {"type":"ready"}\n\n')
    gate.then(() => {
      res.write('data: {"type":"done"}\n\n')
      res.end()
    })
  })
  const gateway = await startGateway(
    gatewayConfig({ upstreams: { dsh: dsh.url, workbuddy: '' } }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/dsh/events`)
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()

    const first = await reader.read()
    assert.match(decoder.decode(first.value), /"type":"ready"/)

    releaseSecondEvent()
    const second = await reader.read()
    assert.match(decoder.decode(second.value), /"type":"done"/)
    await reader.cancel()
  } finally {
    releaseSecondEvent()
    await gateway.close()
    await dsh.close()
  }
})

test('routes the doubao backend and recognizes its config defaults', async () => {
  const doubao = await fakeUpstream(jsonUpstream({ backend: 'doubao' }))
  const gateway = await startGateway(
    gatewayConfig({ backend: 'doubao', upstreams: { dsh: '', workbuddy: '', doubao: doubao.url } }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/doubao/projects`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { backend: 'doubao' })
    assert.equal(doubao.seen[0].url, '/api/v1/dsh/projects')

    const health = await fetch(`${gateway.url}/healthz`)
    assert.equal((await health.json()).backend, 'doubao')

    const override = await fetch(`${gateway.url}/api/v1/agent/projects`, {
      headers: { 'X-Agent-Backend': 'doubao' },
    })
    assert.equal(override.status, 200)
  } finally {
    await gateway.close()
    await doubao.close()
  }

  const config = loadConfig({ AGENT_BACKEND: 'doubao' })
  assert.equal(config.backend, 'doubao')
  assert.equal(config.upstreams.doubao, 'http://127.0.0.1:12546')
})

test('returns 502 when the selected backend is unavailable', async () => {
  const closed = await listen(http.createServer())
  const closedUrl = closed.url
  await closed.close()

  const gateway = await startGateway(
    gatewayConfig({ upstreams: { dsh: closedUrl, workbuddy: '' } }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/dsh/projects`)
    assert.equal(response.status, 502)
    assert.match((await response.json()).error, /unavailable/)
  } finally {
    await gateway.close()
  }
})

test('auto backend picks the first available upstream and reports availability', async () => {
  const closed = await listen(http.createServer())
  const closedUrl = closed.url
  await closed.close()

  const workbuddy = await fakeUpstream((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ status: 'ok', service: 'aidevmob-workbuddy-bridge', version: '0.1.0' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ backend: 'workbuddy' }))
  })
  const gateway = await startGateway(
    gatewayConfig({
      backend: 'auto',
      upstreams: { dsh: closedUrl, workbuddy: workbuddy.url, doubao: '' },
    }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/dsh/projects`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { backend: 'workbuddy' })
    assert.equal(workbuddy.seen.at(-1).url, '/api/v1/dsh/projects')

    const health = await fetch(`${gateway.url}/healthz`)
    const payload = await health.json()
    assert.equal(payload.backend, 'auto')
    assert.equal(payload.resolvedBackend, 'workbuddy')
    assert.equal(payload.backends.dsh.available, false)
    assert.equal(payload.backends.workbuddy.available, true)
    assert.equal(payload.backends.workbuddy.service, 'aidevmob-workbuddy-bridge')
    assert.equal(payload.backends.doubao.available, false)

    const backends = await fetch(`${gateway.url}/api/v1/dsh/gateway/backends`)
    assert.equal(backends.status, 200)
    assert.equal((await backends.json()).resolvedBackend, 'workbuddy')

    const alias = await fetch(`${gateway.url}/api/v1/agent/gateway/backends`)
    assert.equal(alias.status, 200)
  } finally {
    await gateway.close()
    await workbuddy.close()
  }
})

test('X-Agent-Backend auto resolves to a healthy backend and rejects unknown names', async () => {
  const closed = await listen(http.createServer())
  const closedUrl = closed.url
  await closed.close()

  const workbuddy = await fakeUpstream(jsonUpstream({ backend: 'workbuddy' }))
  const gateway = await startGateway(
    gatewayConfig({
      backend: 'dsh',
      upstreams: { dsh: closedUrl, workbuddy: workbuddy.url, doubao: '' },
    }),
  )

  try {
    const response = await fetch(`${gateway.url}/api/v1/dsh/projects`, {
      headers: { 'X-Agent-Backend': 'auto' },
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { backend: 'workbuddy' })

    const invalid = await fetch(`${gateway.url}/api/v1/dsh/projects`, {
      headers: { 'X-Agent-Backend': 'claude' },
    })
    assert.equal(invalid.status, 400)
    assert.match((await invalid.json()).error, /auto, dsh, workbuddy, doubao/)
  } finally {
    await gateway.close()
    await workbuddy.close()
  }
})

test('gateway backend catalog is local, authenticated, and reports 502 when auto has no backend', async () => {
  const dsh = await fakeUpstream(jsonUpstream({ ok: true }))
  const gateway = await startGateway(
    gatewayConfig({
      backend: 'auto',
      token: 'mob-secret',
      upstreams: { dsh: dsh.url, workbuddy: '', doubao: '' },
    }),
  )

  try {
    const unauthorized = await fetch(`${gateway.url}/api/v1/dsh/gateway/backends`)
    assert.equal(unauthorized.status, 401)

    const authorized = await fetch(`${gateway.url}/api/v1/dsh/gateway/backends`, {
      headers: { Authorization: 'Bearer mob-secret' },
    })
    assert.equal(authorized.status, 200)
    const payload = await authorized.json()
    assert.equal(payload.resolvedBackend, 'dsh')
    assert.equal(payload.backends.dsh.available, true)
    assert.ok(dsh.seen.every((request) => request.url === '/healthz'))

    const methodNotAllowed = await fetch(`${gateway.url}/api/v1/dsh/gateway/backends`, {
      method: 'POST',
      headers: { Authorization: 'Bearer mob-secret' },
    })
    assert.equal(methodNotAllowed.status, 405)
  } finally {
    await gateway.close()
    await dsh.close()
  }

  const empty = await startGateway(
    gatewayConfig({ backend: 'auto', upstreams: { dsh: '', workbuddy: '', doubao: '' } }),
  )
  try {
    const response = await fetch(`${empty.url}/api/v1/dsh/projects`)
    assert.equal(response.status, 502)
    assert.match((await response.json()).error, /no agent backend is available/)
  } finally {
    await empty.close()
  }
})

test('loadConfig accepts auto backend and priority order', () => {
  const defaults = loadConfig({})
  assert.equal(defaults.backend, 'auto')
  assert.equal(defaults.listen, '127.0.0.1:12543')
  assert.equal(defaults.upstreams.dsh, 'http://127.0.0.1:12545')
  assert.deepEqual(defaults.autoPriority, ['dsh', 'workbuddy', 'doubao'])
  assert.equal(defaults.healthCacheMs, 1000)
  assert.equal(defaults.probeTimeoutMs, 800)
  assert.equal(loadConfig({ AGENT_BACKEND: 'dsh' }).backend, 'dsh')

  const auto = loadConfig({
    AGENT_BACKEND: 'auto',
    AGENT_AUTO_PRIORITY: 'doubao, workbuddy, doubao',
    AGENT_HEALTH_CACHE_MS: '250',
    AGENT_PROBE_TIMEOUT_MS: '150',
  })
  assert.equal(auto.backend, 'auto')
  assert.deepEqual(auto.autoPriority, ['doubao', 'workbuddy'])
  assert.equal(auto.healthCacheMs, 250)
  assert.equal(auto.probeTimeoutMs, 150)

  assert.throws(() => loadConfig({ AGENT_BACKEND: 'claude' }), /AGENT_BACKEND must be one of/)
  assert.throws(() => loadConfig({ AGENT_AUTO_PRIORITY: 'claude' }), /unknown backend/)
})

import http from 'node:http'

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })
  res.end(body)
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed ?? {})
      } catch (err) {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function isAuthorized(req, token) {
  if (!token) return true
  const header = req.headers.authorization ?? ''
  return header === `Bearer ${token}`
}

function mapErrorStatus(err) {
  if (typeof err?.statusCode === 'number') return err.statusCode
  const code = typeof err?.code === 'string' ? err.code : ''
  if (code.endsWith('/not-found')) return 404
  if (code.endsWith('/bad-request') || code.includes('/invalid') || code.endsWith('/attachment-invalid') || code.endsWith('/title-invalid')) {
    return 400
  }
  if (code.endsWith('/conflict') || code.endsWith('/agent-busy') || code.endsWith('/steer-unavailable') || code.endsWith('/writer-held')) {
    return 409
  }
  if (code.endsWith('/unavailable') || code.endsWith('/models-unavailable') || code.endsWith('/credentials-unavailable')) {
    return 503
  }
  return 500
}

/**
 * Create the HTTP server exposing `/api/v1/dsh/*` for the AiDevMob Android client.
 */
export function createDshMobHttpServer(bridge, { token = '' } = {}) {
  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      })
      res.end()
      return
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'

    if (pathname === '/healthz' || pathname === '/api/v1/dsh/healthz') {
      if (req.method !== 'GET') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      writeJson(res, 200, { status: 'ok', service: 'aidevmob-dsh-plugin', version: '0.2.0' })
      return
    }

    if (!isAuthorized(req, token)) {
      writeJson(res, 401, { error: 'missing or invalid bearer token' })
      return
    }

    try {
      if (pathname === '/api/v1/dsh/projects' && req.method === 'GET') {
        const result = await bridge.listProjects()
        writeJson(res, 200, result)
        return
      }

      if (pathname === '/api/v1/dsh/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        })
        res.write(`data: ${JSON.stringify({ type: 'ready' })}\n\n`)
        const unsubscribe = bridge.onSseEvent((event) => {
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        })
        req.on('close', () => {
          unsubscribe()
        })
        return
      }

      if (pathname === '/api/v1/dsh/sessions' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const result = await bridge.createSession(body)
        writeJson(res, 201, result)
        return
      }

      const sessionMatch = /^\/api\/v1\/dsh\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(pathname)
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1])
        const action = sessionMatch[2] ?? ''

        if (!action && req.method === 'GET') {
          const afterSeqRaw = url.searchParams.get('afterSeq')
          const afterSeq = afterSeqRaw !== null ? Number.parseInt(afterSeqRaw, 10) : -1
          const detail = await bridge.getSessionDetail(
            sessionId,
            Number.isNaN(afterSeq) ? -1 : afterSeq
          )
          writeJson(res, 200, detail)
          return
        }

        if (action === 'capabilities' && req.method === 'GET') {
          const result = await bridge.getSessionCapabilities(sessionId)
          writeJson(res, 200, result)
          return
        }

        if (action === 'command' && req.method === 'POST') {
          const body = await readJsonBody(req)
          const result = await bridge.executeCommand(sessionId, body)
          writeJson(res, 200, result)
          return
        }

        if (action === 'mode' && req.method === 'POST') {
          const body = await readJsonBody(req)
          const result = await bridge.setSessionMode(sessionId, body)
          writeJson(res, 200, result)
          return
        }

        if (action === 'prompt' && req.method === 'POST') {
          const body = await readJsonBody(req)
          const result = await bridge.sendPrompt(sessionId, body)
          writeJson(res, 200, result)
          return
        }

        if (action === 'cancel' && req.method === 'POST') {
          const result = await bridge.cancelSession(sessionId)
          writeJson(res, 200, result)
          return
        }

        if (action === 'approval' && req.method === 'POST') {
          const body = await readJsonBody(req)
          const result = await bridge.decideApproval(sessionId, body)
          writeJson(res, 200, result)
          return
        }

        if (action === 'question' && req.method === 'POST') {
          const body = await readJsonBody(req)
          const result = await bridge.answerQuestion(sessionId, body)
          writeJson(res, 200, result)
          return
        }
      }

      writeJson(res, 404, { error: 'dsh route not found' })
    } catch (err) {
      const status = mapErrorStatus(err)
      writeJson(res, status, { error: err instanceof Error ? err.message : String(err) })
    }
  })
}

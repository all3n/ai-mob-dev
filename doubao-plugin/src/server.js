import http from 'node:http'

export const API_PREFIXES = ['/api/v1/doubao', '/api/v1/dsh']

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })
  res.end(JSON.stringify(payload))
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
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {})
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function isAuthorized(req, token) {
  if (!token) return true
  return (req.headers.authorization ?? '') === `Bearer ${token}`
}

function statusForError(err) {
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600) return err.status
  if (typeof err?.statusCode === 'number') return err.statusCode
  if (/not found or already/i.test(String(err?.message ?? ''))) return 404
  return 500
}

/**
 * Exposes the Doubao bridge using the same DTOs and route shapes as the DSH mobile API.
 *
 * Both `/api/v1/doubao/*` and `/api/v1/dsh/*` aliases are accepted: the latter lets the Android
 * client point directly at this service without changing its endpoint dialog.
 */
export function createDoubaoMobHttpServer(bridge, { token = '' } = {}) {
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

    if (pathname === '/healthz' || API_PREFIXES.some((prefix) => pathname === `${prefix}/healthz`)) {
      if (req.method !== 'GET') {
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      writeJson(res, 200, {
        status: 'ok',
        service: 'aidevmob-doubao-bridge',
        version: '0.1.0',
        backend: 'doubao',
      })
      return
    }

    if (!isAuthorized(req, token)) {
      writeJson(res, 401, { error: 'missing or invalid bearer token' })
      return
    }

    const prefix = API_PREFIXES.find((candidate) => pathname === candidate || pathname.startsWith(`${candidate}/`))
    if (!prefix) {
      writeJson(res, 404, { error: 'doubao route not found' })
      return
    }
    const route = pathname.slice(prefix.length) || '/'

    try {
      if (route === '/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        })
        res.write(`data: ${JSON.stringify({ type: 'ready' })}\n\n`)
        const unsubscribe = bridge.onSseEvent((event) => res.write(`data: ${JSON.stringify(event)}\n\n`))
        req.on('close', unsubscribe)
        return
      }

      if (route === '/projects' && req.method === 'GET') {
        writeJson(res, 200, await bridge.listProjects())
        return
      }

      if (route === '/sessions' && req.method === 'POST') {
        writeJson(res, 201, await bridge.createSession(await readJsonBody(req)))
        return
      }

      const sessionMatch = /^\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(route)
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1])
        const action = sessionMatch[2] ?? ''

        if (!action && req.method === 'GET') {
          const raw = url.searchParams.get('afterSeq')
          const parsed = raw === null ? -1 : Number.parseInt(raw, 10)
          writeJson(res, 200, await bridge.getSessionDetail(sessionId, Number.isNaN(parsed) ? -1 : parsed))
          return
        }

        if (action === 'capabilities' && req.method === 'GET') {
          writeJson(res, 200, await bridge.getSessionCapabilities(sessionId))
          return
        }

        if (action === 'command' && req.method === 'POST') {
          writeJson(res, 200, await bridge.executeCommand(sessionId, await readJsonBody(req)))
          return
        }

        if (action === 'mode' && req.method === 'POST') {
          writeJson(res, 200, await bridge.setSessionMode(sessionId, await readJsonBody(req)))
          return
        }

        if (action === 'prompt' && req.method === 'POST') {
          writeJson(res, 200, await bridge.sendPrompt(sessionId, await readJsonBody(req)))
          return
        }

        if (action === 'cancel' && req.method === 'POST') {
          writeJson(res, 200, await bridge.cancelSession(sessionId))
          return
        }

        if (action === 'approval' && req.method === 'POST') {
          writeJson(res, 200, await bridge.decideApproval(sessionId, await readJsonBody(req)))
          return
        }

        if (action === 'question' && req.method === 'POST') {
          writeJson(res, 200, await bridge.answerQuestion(sessionId, await readJsonBody(req)))
          return
        }
      }

      writeJson(res, 404, { error: 'doubao route not found' })
    } catch (err) {
      writeJson(res, statusForError(err), { error: err instanceof Error ? err.message : String(err) })
    }
  })
}

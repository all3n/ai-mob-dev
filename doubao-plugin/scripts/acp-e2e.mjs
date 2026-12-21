#!/usr/bin/env node
/**
 * End-to-end check against the real, logged-in Doubao CLI.
 *
 * Starts the bridge in-process with `doubao acp serve`, drives it through the same HTTP API the
 * Android client uses, approves a real write permission request and checks the resulting session
 * list/detail. Development/verification tool; requires `doubao` on PATH or DOUBAO_CLI_BIN.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DoubaoMobBridge } from '../src/bridge.js'
import { createDoubaoMobHttpServer } from '../src/server.js'

const command = process.env.DOUBAO_CLI_BIN ?? 'doubao'
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-e2e-work-'))
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-e2e-state-'))
const logDir = process.argv[2] ?? process.env.DOUBAO_E2E_LOG_DIR
if (logDir) fs.mkdirSync(logDir, { recursive: true })

function log(step, detail) {
  const line = `[${step}] ${detail}`
  console.log(line)
  if (logDir) fs.appendFileSync(path.join(logDir, 'e2e.log'), `${line}\n`)
}

async function request(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options?.headers ?? {}) },
  })
  return { status: response.status, body: await response.json() }
}

async function main() {
  const bridge = new DoubaoMobBridge({
    command,
    args: ['acp', 'serve'],
    env: process.env,
    cwd: workDir,
    sessionIndexPath: path.join(stateDir, 'sessions.json'),
    idleMs: 0,
    requestTimeoutMs: 180000,
  })
  const server = createDoubaoMobHttpServer(bridge)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  log('health', JSON.stringify((await request(`${base}/healthz`)).body))

  let sessionId = ''
  try {
    const started = Date.now()
    const projects = await request(`${base}/api/v1/dsh/projects`)
    log('projects', `status=${projects.status} count=${projects.body.projects.length} elapsedMs=${Date.now() - started}`)

    const created = await request(`${base}/api/v1/dsh/sessions`, {
      method: 'POST',
      body: JSON.stringify({ cwd: workDir }),
    })
    if (created.status !== 201) throw new Error(`create session failed: ${created.status} ${JSON.stringify(created.body)}`)
    sessionId = created.body.sessionId
    log('created', sessionId)
    const loaded = await request(`${base}/api/v1/dsh/sessions/${sessionId}`)
    log('loaded', `permissionPreset=${loaded.body.session.permissionPreset} planAvailable=${loaded.body.session.planMode.available} items=${loaded.body.items.length}`)

    const promptText = '请在当前目录创建文件 bridge-check.txt，内容为 ok，然后用一句话确认。'
    const promptPromise = request(`${base}/api/v1/dsh/sessions/${sessionId}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: promptText }),
    })

    const deadline = Date.now() + 180000
    let approved = false
    let lastDetail = null
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      const detail = await request(`${base}/api/v1/dsh/sessions/${sessionId}`)
      if (detail.status !== 200) continue
      lastDetail = detail.body
      const approval = detail.body.pendingApprovals[0]
      if (approval && !approved) {
        approved = true
        log('approval', `tool=${approval.toolName} args=${String(approval.arguments).slice(0, 160)}`)
        const decided = await request(`${base}/api/v1/dsh/sessions/${sessionId}/approval`, {
          method: 'POST',
          body: JSON.stringify({ approvalId: approval.id, decision: 'allowed-once' }),
        })
        log('approval-decided', `${decided.status} ${JSON.stringify(decided.body)}`)
        continue
      }
      if (!detail.body.session.running && detail.body.items.length > 0) break
    }
    const promptResult = await promptPromise
    log('prompt', `status=${promptResult.status} ${JSON.stringify(promptResult.body)}`)

    const detail = (await request(`${base}/api/v1/dsh/sessions/${sessionId}`)).body
    const kinds = detail.items.map((item) => item.kind).join(',')
    log('detail', `kinds=[${kinds}] activeStream=${detail.activeStream} running=${detail.session.running} preset=${detail.session.permissionPreset}`)
    const userItem = detail.items.find((item) => item.kind === 'user_message' && item.text === promptText)
    log('detail-check', `userItem=${Boolean(userItem)} approvalsLeft=${detail.pendingApprovals.length}`)
    const toolCalls = detail.items.filter((item) => item.kind === 'tool_call')
    log('tools', toolCalls.map((item) => `${item.toolName}:${item.status}`).join(' | '))
    const assistantText = detail.items.filter((item) => item.kind === 'assistant_message' && item.text).map((item) => item.text).join('').trim()
    log('assistant', assistantText.slice(0, 200))
    log('file', fs.existsSync(path.join(workDir, 'bridge-check.txt'))
      ? `exists content=${JSON.stringify(fs.readFileSync(path.join(workDir, 'bridge-check.txt'), 'utf8'))}`
      : 'MISSING')

    const afterList = await request(`${base}/api/v1/dsh/projects`)
    const entry = afterList.body.projects.flatMap((project) => project.sessions).find((session) => session.sessionId === sessionId)
    log('list-after', entry
      ? `title=${JSON.stringify(entry.title)} updatedAt=${entry.updatedAt} finite=${Number.isFinite(entry.updatedAt)} createdAt=${entry.createdAt}`
      : 'NOT FOUND')

    const auto = await request(`${base}/api/v1/dsh/sessions/${sessionId}/mode`, {
      method: 'POST',
      body: JSON.stringify({ permissionPreset: 'auto' }),
    })
    log('mode-auto', `${auto.status} ${JSON.stringify(auto.body)}`)
    const planOn = await request(`${base}/api/v1/dsh/sessions/${sessionId}/mode`, {
      method: 'POST',
      body: JSON.stringify({ planMode: true }),
    })
    log('mode-plan-on', `${planOn.status} ${JSON.stringify(planOn.body)}`)
    const planOff = await request(`${base}/api/v1/dsh/sessions/${sessionId}/mode`, {
      method: 'POST',
      body: JSON.stringify({ planMode: false }),
    })
    log('mode-plan-off', `${planOff.status} ${JSON.stringify(planOff.body)}`)

    const capabilities = await request(`${base}/api/v1/dsh/sessions/${sessionId}/capabilities`)
    log('capabilities', `commands=${capabilities.body.commands.length} options=${capabilities.body.permissionCatalog.options.map((option) => option.value).join(',')} current=${capabilities.body.permissionCatalog.currentValue}`)
    log('ok', 'end-to-end completed')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await bridge.close()
  }
}

main().catch((err) => {
  console.error('[failed]', err?.stack ?? err)
  process.exitCode = 1
})

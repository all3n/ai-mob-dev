# @aidevmob/doubao-bridge

Mobile bridge for the official **Doubao CLI** (`@bytedance/doubao-cli`). It speaks ACP
(`doubao acp serve`, JSON-RPC 2.0 over stdio) and exposes the same session DTOs and REST routes as
`@aidevmob/dsh-plugin`, so the Android Agent tab, `aidevmob-server` and `agent-gateway` work
without changes.

```
Android Agent tab (/api/v1/dsh/*) — single endpoint 127.0.0.1:12543
  └─ agent-gateway :12543  (AGENT_BACKEND=auto|doubao; backend chips in the app)
       └─ doubao-plugin :12546
            └─ doubao acp serve (stdio JSON-RPC 2.0)
                 └─ Doubao cloud service
```

`aidevmob-server :12541/api/v1/dsh/*` can still sit in front of the gateway when it is used.

## Prerequisites

- Node.js 18+
- Doubao CLI installed and logged in on the host:

```bash
npm install -g @bytedance/doubao-cli
doubao login
doubao auth status --verify
```

The bridge never stores credentials and never auto-approves tool calls.

## Live verification (2026-12-21)

Verified on Windows x64 with `@bytedance/doubao-cli@2.41.1` and a logged-in account using
`scripts/acp-probe.mjs`, `scripts/acp-probe-extra.mjs` and `scripts/acp-e2e.mjs`. The redacted
transcript lives in `test/fixtures/live-acp-2.41.1.json`.

What the real CLI does (all reflected in `src/bridge.js` and the fixture tests):

- `initialize` returns `protocolVersion: 1`, `agentCapabilities.loadSession: true`,
  `sessionCapabilities.list: {}` and `authMethods: []`.
- `session/new` / `session/load` return `modes` (`currentModeId` + `availableModes`: `default`,
  `auto`, `bypass_permissions`, `plan`) and `configOptions` (`_permissions`, `model`, `effort`).
  `session/list` entries contain only `sessionId`, `cwd`, `title` and an ISO-8601 `updatedAt`
  string (no `createdAt`); the bridge parses ISO timestamps and falls back `createdAt` to
  `updatedAt`.
- `session/set_mode` works for every advertised mode and emits `current_mode_update` followed by
  `config_option_update`. `session/set_config_option` handles `_permissions` / `effort`;
  `session/set_model` switches the model. Plan is a mode in Doubao, so the bridge keeps reporting
  the previous permission preset while `plan` is active and hides `plan` from the preset list.
- Live `session/prompt` streams do **not** emit `user_message_chunk`; only `session/load` replay
  does. The bridge records the outgoing prompt as a user timeline item once a turn starts.
- Tool updates carry `status: pending|in_progress|completed`, `rawInput`, `rawOutput` and
  `content: [{ type: "content", content: { type: "text", text } }]`.
- `session/request_permission` was observed with only `allow_once` / `reject_once` options
  (`optionId` and `kind` both set). Approvals map onto those option ids; an "always" decision falls
  back to `allow_once` because the CLI does not offer an always-allow option in that mode.
- A `session/cancel` notification settles `session/prompt` with `stopReason: "cancelled"`.
- `elicitation/create` was **not** triggered by a prompt asking for a structured multiple-choice
  question (the model replied in plain text); the handler follows the ACP/MCP schema but still
  needs a live sample to confirm the exact request shape.
- Streaming chunks are returned as timeline items only; `activeStream` is always `null` so polling
  clients do not render the reply twice.

## Run

```bash
cd doubao-plugin
npm start
```

Default listen address: `http://127.0.0.1:12546`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AIDEVMOB_DOUBAO_ADDR` | `127.0.0.1:12546` | Bridge HTTP listen address |
| `DOUBAO_CLI_BIN` | `doubao` | CLI executable; `.cmd` shims are resolved to their Node entry point on Windows |
| `DOUBAO_ACP_MODEL` | empty | Optional `--model` passed to `doubao acp serve` |
| `DOUBAO_ACP_EFFORT` | empty | Optional `--effort` passed to `doubao acp serve` |
| `AIDEVMOB_API_TOKEN` | empty | Bearer token clients must present |
| `DOUBAO_SESSION_INDEX` | `~/.aidevmob/doubao-sessions.json` | Session metadata cache (`sessionId`, `cwd`, `title`, timestamps; never prompts) |
| `DOUBAO_IDLE_MS` | `300000` | Reap an idle per-session ACP runtime after this many milliseconds (`0` disables) |
| `DOUBAO_PERMISSION_TIMEOUT_MS` | `600000` | Auto-cancel a pending approval after this deadline (`0` disables) |

Start the bridge before the gateway:

```bash
cd doubao-plugin && npm start

# another terminal
cd agent-gateway
AGENT_BACKEND=doubao \
DOUBAO_UPSTREAM=http://127.0.0.1:12546 \
AGENT_API_TOKEN=mob-secret \
AGENT_UPSTREAM_TOKEN=bridge-secret \
npm start
```

Then point `aidevmob-server` at the gateway (`--agent-addr 127.0.0.1:12543`), or leave the gateway on its default `AGENT_BACKEND=auto` and pick **Auto / 豆包** in the Android Agent tab's backend chip row. Root `install.bat --install-doubao-cli` / `install.sh --install-doubao-cli` installs the CLI when missing and configures the gateway.

## Routes

Both `/api/v1/doubao/*` and `/api/v1/dsh/*` are accepted.

| Method | Route | Bridge method |
| --- | --- | --- |
| `GET` | `/healthz` | Service status (`aidevmob-doubao-bridge`) |
| `GET` | `/events` | SSE stream (`ready`, `timeline`, `approval`, `question`, ...) |
| `GET` | `/projects` | `listProjects()` (`session/list` + local index) |
| `POST` | `/sessions` | `createSession({ cwd, prompt })` (`session/new`) |
| `GET` | `/sessions/:id?afterSeq=` | `getSessionDetail()` (`session/load` when cold) |
| `GET` | `/sessions/:id/capabilities` | `getSessionCapabilities()` |
| `POST` | `/sessions/:id/prompt` | `sendPrompt({ text, mode })` (`session/prompt`) |
| `POST` | `/sessions/:id/cancel` | `cancelSession()` (`session/cancel`) |
| `POST` | `/sessions/:id/approval` | `decideApproval()` (responds to `session/request_permission`) |
| `POST` | `/sessions/:id/question` | `answerQuestion()` (responds to `elicitation/create`) |
| `POST` | `/sessions/:id/mode` | `setSessionMode()` (`session/set_mode`) |
| `POST` | `/sessions/:id/command` | `executeCommand()` (slash line via `session/prompt`) |

## Capability notes

| Capability | Status |
| --- | --- |
| Project/session list | ACP `session/list` (local device sessions) merged with the local index |
| Live timeline | Text and thinking chunks, tool calls/updates |
| Send prompt | `queue` supported; `steer` is downgraded to a queued turn (Doubao has no in-turn steering) |
| Stop turn | `session/cancel` (never SIGINT; Windows cannot emit a `cancelled` result frame) |
| Tool approval | `session/request_permission` mapped onto the existing approval card (`allow_once` / `reject_once`) |
| Multi-question form | `elicitation/create` mapped onto the existing question card (tolerant schema parsing; not observed in live prompts yet) |
| Permission mode | `session/set_mode` using the session's advertised modes (`default`, `auto`, `bypass_permissions`, `plan`) |
| Model / reasoning effort | Present in `configOptions` and switchable via `session/set_model` / `session/set_config_option`, but not yet exposed in the Android UI |
| Slash commands / Skills | `available_commands_update` + slash line via `session/prompt` |
| Image/file output, usage, HTTP MCP | Not available through Doubao ACP (text paths/links only) |
| Existing Doubao desktop/cloud history | Not guaranteed: `doubao --list` IDs are cloud IDs and are not valid ACP session IDs |

## Runtime design

- Each session owns a lazily started `doubao acp serve` process and is resumed with
  `session/load` (requires the original `cwd`, persisted in the session index).
- `session/update` notifications are projected with the same rules as `workbuddy-plugin`:
  `agent_message_chunk` → assistant text, `agent_thought_chunk` → thinking, `tool_call` /
  `tool_call_update` → tool items, `available_commands_update` → completion entries,
  `current_mode_update` → active mode, `session_info_update` → title.
- Inbound `session/request_permission` and `elicitation/create` requests stay pending while the
  HTTP request returns, and are answered through `/approval` and `/question`. Cancelling a session
  answers every pending request with `cancelled`/`cancel` so the CLI process never blocks forever.
- A crashed runtime fails the active turn with `stopReason: "error"`; the next request starts a
  fresh runtime and reloads the session.
- On shutdown the bridge closes stdin first, then kills the child process tree (`taskkill /T /F` on
  Windows, `SIGTERM` elsewhere).

## Tests

```bash
npm test
```

The suite has two parts and runs 15 tests:

- `test/fake-acp-server.mjs` — scripted ACP scenarios covering project listing, replay and
  incremental reads, capabilities and mode switching, create/prompt/queue/steer/command, approval
  allow/deny, elicitation answers, cancellation (including a pending approval), runtime crash
  recovery, the session-index fallback when `session/list` is unsupported, bearer auth, and
  Windows `.cmd` shim resolution.
- `test/fake-acp-live.mjs` + `test/fixtures/live-acp-2.41.1.json` — replays the redacted live
  transcript (ISO `session/list` timestamps, `session/load` history, live prompt without
  `user_message_chunk`, real `allow_once`/`reject_once` approvals, mode + config updates, cancel).

Optional live probes (need a logged-in CLI; set `DOUBAO_CLI_BIN` when `doubao` is not on `PATH`):

```bash
node scripts/acp-probe.mjs            # initialize/session/new/list/prompt/load transcript
node scripts/acp-probe-extra.mjs      # modes, config options, cancel, elicitation attempt
node scripts/acp-e2e.mjs              # full bridge HTTP flow with a real approval
node scripts/acp-e2e.mjs /tmp/out     # same, also appends e2e.log to /tmp/out
```

The probes write raw JSONL to `%TEMP%/doubao-acp-probe/` (or the given directory).

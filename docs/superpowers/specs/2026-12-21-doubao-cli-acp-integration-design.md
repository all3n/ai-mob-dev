# Doubao CLI ACP Integration Design Specification

**Date:** 2026-12-21  
**Topic:** Adding Doubao as a third agent backend behind `agent-gateway` using the official `doubao acp serve` protocol  
**Status:** Phase 0 partially completed (CLI 2.41.1 installed and help verified; live `doubao acp serve` needs an interactive login, so Windows ACP capture is still pending). Phase 1 MVP and provisional Phase 2 (approvals, questions, modes) are implemented and covered by a scripted fake ACP server.

---

## 1. Conclusion

Doubao desktop (豆包电脑版 / 豆包工作) cannot be integrated directly: it exposes no local HTTP API, no session-control API, and no external approval API. Its official extension surface runs in the opposite direction — Doubao is the host that calls third-party MCP servers, plugins, Skills and Hooks.

The feasible integration target is the official **Doubao CLI** (`@bytedance/doubao-cli`), which is a standalone agent runtime that can operate local files and commands without the desktop client. It exposes two machine-usable transports over local stdio:

1. **ACP mode (preferred):** `doubao acp serve` — bidirectional JSON-RPC 2.0 over stdin/stdout, per-session runtime, `session/load` resume.
2. **stream-json mode (fallback):** `doubao -p <prompt> --output-format stream-json --resume <id>` — one process per turn, Claude-Code-shaped NDJSON events, no interactive approval interception.

ACP is preferred because its event model (`session/update`, `tool_call`, `agent_message_chunk`, `current_mode_update`, `available_commands_update`) maps almost one-to-one onto the DTOs already consumed by the Android Agent tab and implemented by `workbuddy-plugin`. ACP also supports real-time `session/request_permission`, which is the only way to preserve DSH-style tool approvals.

The recommended architecture adds `doubao-plugin/` as a fourth Node process and a `doubao` backend in `agent-gateway`. The Go gateway, Android client and DSH/WorkBuddy bridges remain unchanged.

---

## 2. Evidence and version baseline

| Item | Finding | Source |
| --- | --- | --- |
| Desktop client API | No official local HTTP/RPC/session-control API; extension direction is host-calls-tool (MCP, plugins, Skills, Hooks) | Doubao Work open-platform docs, Dec 2026 |
| Official CLI package | `@bytedance/doubao-cli`, latest `2.41.1` (published 2026-12-17); Node.js 18+; Windows x64 / macOS ARM64 / Linux x64 | npm package page |
| ACP mode | `doubao acp serve`, tested by community against CLI `2.38.4` on Linux/macOS; Paseo plugin default transport | Paseo Doubao plugin page |
| ACP capabilities | `session/request_permission`, `elicitation/create`, streaming text/thinking, tool cards, plan/todo updates, slash commands, Skills, stdio MCP, history replay, `session/load` resume | Paseo plugin page; codex-host Doubao harness docs |
| ACP boundaries | Text-only content blocks; images/files delivered as links or paths; HTTP/SSE MCP filtered out; no `usage_update`, in-turn steering, `session/revert`, `session/archive`; `auto` approval mode availability is version/account dependent | Paseo plugin page; codex-host CAPABILITIES.md |
| Session IDs | `doubao --list` returns cloud session IDs (numeric) that are **not** valid ACP session IDs (UUIDs); ACP `session/list` without `cwd` lists only local-device ACP sessions; `session/load` requires the original `cwd` | codex-host CAPABILITIES.md |
| stream-json wire shape | Frames mirror Claude Code: `system/init`, `assistant`, `user`, `stream_event`, `result`; `result.result` is an object `{type:"text", content:"..."}`; tool IDs are namespaced `:tool_use:` / `:tool_result:` | lobehub PR #23875 (v2.38.2 frames); dsh-cliworker protocol doc (v2.37.2) |
| stdin constraint | CLI validates fd 0 with `fstat`; a Node `pipe` socket fails on POSIX. Use `-p <prompt>` argv or a regular-file fd (`-p -`) | lobehub PR #23875; dsh-cliworker protocol doc |
| Permissions (stream-json) | `ask_always` rejected on Windows (`invalid_arguments`, exit 2); Windows uses `ask_risky`; `always_allow` and `--dangerously-bypass-approvals-and-sandbox` work | dsh-cliworker protocol doc (Windows 2.37.2 / 2.38.1 tested) |
| Stop (stream-json) | SIGINT exits 130 with `result/error_during_execution` + `error.code=cancelled`; Windows SIGINT terminates without a `cancelled` frame | dsh-cliworker protocol doc |
| Windows ACP verification | Community ACP validation is Linux/macOS only; Windows ACP behavior is **unverified** and must be spiked first | Paseo plugin page; codex-host docs |

---

## 3. Integration options

| Option | Can list sessions | Send prompt | Stream progress | Tool approval | Verdict |
| --- | --- | --- | --- | --- | --- |
| Desktop client official API | No | No | No | No | Not feasible |
| Desktop client CDP / UI automation | Fragile | Fragile | Fragile | Bypasses Doubao approval chain | Reject |
| Official CLI — stream-json | Read-only via `--list --output-format json`; cloud IDs unusable for resume via ACP | Yes | Yes (NDJSON stdout) | No real-time interception; CLI auto-denies then optional retry | Fallback only |
| Official CLI — ACP (`doubao acp serve`) | ACP `session/list` (local device sessions) | Yes (`session/prompt`) | Yes (`session/update`) | Yes (`session/request_permission`) | **Primary path** |
| OpenAPI (ISV) | Cloud conversations | Yes | Yes | No desktop tools; ISV qualification required | Out of scope |

---

## 4. Target architecture

```
Android Agent tab (unchanged, /api/v1/dsh/*)
  └─ aidevmob-server :12541
       └─ agent-gateway :12545  (AGENT_BACKEND=doubao)
            └─ doubao-plugin :12546  (HTTP, DSH DTOs)
                 └─ doubao acp serve  (stdio JSON-RPC 2.0)
                      └─ Doubao cloud service
```

Deployment:

```bash
# 1. Host prerequisites
npm install -g @bytedance/doubao-cli
doubao login
doubao auth status --verify

# 2. Bridge
cd doubao-plugin && DOUBAO_CLI_BIN=doubao npm start   # 127.0.0.1:12546

# 3. Unified gateway
AGENT_BACKEND=doubao \
DOUBAO_UPSTREAM=http://127.0.0.1:12546 \
AGENT_API_TOKEN=mob-secret \
npm --prefix agent-gateway start
```

`agent-gateway` changes are small: add `doubao` to the backend set and add `DEFAULT_UPSTREAMS.doubao = 'http://127.0.0.1:12546'`. The Go gateway already proxies to a single `--agent-addr` and needs no code change.

---

## 5. Bridge contract mapping

`doubao-plugin` must implement the same public methods as `workbuddy-plugin/src/bridge.js` so the existing HTTP route layer and Android DTO parser work unchanged.

| DTO method | ACP call / event | Notes |
| --- | --- | --- |
| `listProjects()` | `session/list` (paginated) + local metadata cache | Group by `cwd` into project entries. ACP only exposes local-device sessions; historical cloud sessions from `doubao --list` are not loadable by ACP and should not be mixed in unless explicitly marked read-only. |
| `getSessionDetail(id, afterSeq)` | `session/load` when runtime is cold; `session/update` for live items | `session/load` replays history as `session/update`; ingest replays with `fromReplay=true` and dedupe by message/tool IDs. `afterSeq` slicing stays in the bridge. |
| `createSession({ cwd, prompt })` | `session/new` then optional `session/prompt` | `cwd` must be absolute. |
| `sendPrompt(id, { text, mode })` | `session/prompt` | Only `queue` is supported. `mode=steer` should be treated as queue or rejected with a clear capability error; Doubao has no in-turn steering. |
| `cancelSession(id)` | `session/cancel` notification | ACP cancellation is the supported path on every platform; do not rely on SIGINT (Windows cannot produce a `cancelled` result frame). |
| `decideApproval(id, { approvalId, decision })` | Respond to inbound JSON-RPC request `session/request_permission` | Response shape: `{outcome:{outcome:"selected", optionId}}` or `{outcome:{outcome:"cancelled"}}`. Map bridge decisions to the option whose `kind` is `allow_once` / `allow_always` / `reject_once` / `reject_always`. |
| `answerQuestion(id, { callId, answers })` | Respond to inbound `elicitation/create` (ACP extension) | Exact response schema must be captured from a live request before implementation; map question text/options into the existing `pendingQuestions` DTO. |
| `getSessionCapabilities(id)` | `session/new` / `load` result `availableModes`, `configOptions`, `available_commands_update` | Expose permission modes and commands; report unsupported plan mode as `{available:false}` if the session does not advertise it. |
| `executeCommand(id, { line })` | `session/prompt` with the slash line | ACP forwards slash commands and cloud Skills; surface `available_commands_update` as completion entries. |
| `setSessionMode(id, { permissionPreset, planMode })` | `session/set_mode` | Mode IDs must come from the session's advertised `availableModes`. Known mapping referenced by community adapters: `default` → always ask, `auto` → ask when risky, `plan` → plan mode, `bypass_permissions` → allow all. Verify on the target CLI version; `auto` is reported missing by some ACP clients. |
| `onSseEvent(listener)` | Bridge-emitted events | Emit `timeline`, `approval`, `question` events exactly like `workbuddy-plugin` so the Android SSE client behaves identically. |

### 5.1 `session/update` projection

Reuse the ingestion rules already implemented in `workbuddy-plugin/src/bridge.js` (`ingestUpdate`):

| ACP `sessionUpdate` | DTO item |
| --- | --- |
| `agent_message_chunk` | `assistant_message` streamed `text` |
| `agent_thought_chunk` | `assistant_message` streamed `thinking` (`isThinking=true`) |
| `user_message_chunk` | `user_message` |
| `tool_call` | `tool_call` item with `toolName`, serialized `rawInput` |
| `tool_call_update` | Update `status`, `content`, `rawOutput`; map `failed` to `isError` |
| `plan` | Plan/todo display item or capability state (do not assume it is a permission mode) |
| `available_commands_update` | `capabilities.commands` |
| `current_mode_update` | `session.currentModeId` / `permissionPreset` |
| `session_info_update` | `session.title` |
| `usage_update` | Not emitted by Doubao 2.38.x; tolerate and ignore for forward compatibility |

---

## 6. ACP stdio client design

### 6.1 Process and JSON-RPC demultiplexing

`workbuddy-plugin`'s `AcpConnection` assumes HTTP request/response: notifications ride along in the response body. `doubao acp serve` is a persistent bidirectional stdio stream, so a new `DoubaoAcpClient` is required:

- Spawn `doubao acp serve` with `stdio: ['pipe', 'pipe', 'pipe']`, `shell: false` on POSIX. On Windows resolve the real executable rather than relying on `.cmd` shim argument semantics, or spawn through `cmd.exe /d /s /c` with an argument array that avoids shell injection.
- Read stdout line by line; parse each non-empty line as one JSON-RPC message.
- Demux by shape:
  - message with `id` and (`result` or `error`) → resolve/reject pending outbound request.
  - message with `method` and `id` → inbound request from Doubao (`session/request_permission`, `elicitation/create`, `fs/read_text_file`, possibly terminal methods). Handle concurrently and reply with the same `id`.
  - message with `method` and no `id` → notification (`session/update`).
- A pending `session/prompt` must not block inbound requests or notifications. The read loop stays independent of the prompt promise.
- Keep bounded stderr ring buffer for diagnostics; never log prompt content or tokens.

### 6.2 Session runtime

- Maintain `sessionId → runtime` (child process, cwd, active turn, pending approvals/questions, state cache).
- Follow the tested community pattern: one `doubao acp serve` runtime per session, created lazily, reaped after ~5 minutes idle. Alternatively one process with multiple sessions can be evaluated, but per-session isolation avoids one crashed runtime killing all sessions and matches Doubao's tested behavior.
- Cold resume: call `session/load` with the stored `sessionId` and original `cwd`. `session/load` replays history via `session/update` before returning; ingest those updates with `fromReplay=true`.
- Persist a small session index under the user config directory (for example `~/.aidevmob/doubao-sessions.json`, mode `0600`) with `{sessionId, cwd, title, createdAt, updatedAt}`. ACP `session/list` metadata can be sparse; cached metadata fills project grouping and sorting. Never store prompt text.
- Concurrency: one active turn per session. Additional prompts queue in the bridge; `session/prompt` for an already-busy session is rejected by Doubao.

### 6.3 Permission flow

1. Doubao sends inbound `session/request_permission` with `{sessionId, toolCall:{toolCallId,...}, options:[{optionId,name,kind}]}`.
2. Bridge stores a pending approval keyed by a bridge-generated `approvalId`, emits `{type:'approval', sessionId, approvalId}`.
3. Android shows the existing approval card with tool title/raw input and the options mapped from `kind`.
4. `decideApproval` resolves the stored JSON-RPC request id with `{outcome:{outcome:'selected', optionId}}`, or `{outcome:{outcome:'cancelled'}}` when the turn is cancelled.
5. If the session is cancelled while an approval is pending, every pending request for that session must be answered with `cancelled`; otherwise Doubao may block waiting for the client.

Timeout policy: if no client decision arrives before a configurable deadline (default 10 minutes), cancel the turn and answer `cancelled`, rather than leaving the child process hung.

### 6.4 Cancellation and shutdown

- `cancelSession`: send `session/cancel` notification for the session; mark state not running. Wait for the prompt request to settle (Doubao returns cancelled per community reports) with a bounded timeout, then reap the runtime if it does not settle.
- On bridge shutdown: cancel active sessions, close stdin, wait briefly, then kill child process trees. On POSIX use process groups. On Windows use `taskkill /T /F` only after graceful close fails.
- Do not leave orphan `doubao` service processes; the CLI may spawn a shared background service that it manages itself.

### 6.5 Filesystem callbacks

If the bridge advertises `fs.readTextFile` or `fs.writeTextFile` capabilities, implement them strictly:

- Resolve `path` against the session's `cwd`, reject paths outside the session root with JSON-RPC error.
- Cap read size (for example 256 KiB) and reject binary content.
- Do not advertise capabilities that are not implemented; Doubao will then do file work through its own tools.

For the first version, advertise no filesystem capability and no terminal capability. Only `session/request_permission` and `elicitation/create` handling is required.

---

## 7. Capability matrix vs DSH

| Capability | DSH | WorkBuddy bridge | Doubao ACP bridge |
| --- | --- | --- | --- |
| Project/session list | Full | Full | Partial: ACP local-device sessions only; cloud desktop history not loadable |
| Live reasoning/text timeline | Yes | Yes | Yes (text + thinking chunks; text-only content blocks) |
| Tool call cards | Yes | Yes | Yes (shell/read/write/edit/search/fetch/think/switch_mode) |
| Send prompt (queue) | Yes | Yes | Yes |
| Steer / in-turn interruption | Yes | Approximated | No; queue or reject |
| Stop turn | Yes | Yes | Yes via `session/cancel` |
| Tool approval | Yes | Yes | Yes via `session/request_permission` (ACP mode) |
| Multi-question form | Yes | Yes | `elicitation/create`; schema to be captured |
| Permission mode switch | Yes | Yes | Via `session/set_mode` using advertised modes; `auto` availability varies |
| Plan mode | Yes | Approximated | Plan updates displayable; mode switching depends on `availableModes` |
| Slash commands / Skills | Yes | Pass-through | Yes via ACP commands/Skills |
| Model / reasoning effort | Yes | Partial | `session/set_config_option` if advertised in `configOptions` |
| Image/file output | Yes | Text + links | Text links/paths only |
| Usage/token data | Yes | No | No (`usage_update` absent) |
| HTTP/SSE MCP | Yes | n/a | Filtered; stdio MCP only |

The main product gap is session discovery: sessions created through this bridge are controllable and resumable, but existing Doubao desktop/cloud conversations are not guaranteed to appear in ACP `session/list`, and numeric `--list` IDs cannot be used with `session/load`.

---

## 8. Risks and mitigations

1. **Protocol drift / Beta surface.** ACP behavior is verified by third parties against CLI 2.38.4; npm already ships 2.41.1. Mitigation: pin a tested minor range, feature-detect via `initialize`/`session/new`, and keep the stream-json adapter as a fallback.
2. **Windows ACP unverified.** All community ACP evidence is Linux/macOS. Mitigation: make a Windows spike the first task; if `doubao acp serve` is broken on Windows, fall back to stream-json with explicit "approval not interceptable" messaging.
3. **Login and account requirements.** Requires `doubao login` and may require a paid/team plan. Mitigation: expose a `/healthz` field reporting `auth status --verify` result; document login steps; do not store credentials.
4. **Process and concurrency complexity.** Persistent stdio, pending JSON-RPC requests, per-session runtimes, idle reaping and cancellation races. Mitigation: isolate in `DoubaoAcpClient`, test against a scripted fake ACP server covering out-of-order notifications, inbound requests during `session/prompt`, cancellation and child crash.
5. **Approval deadlocks.** A pending `session/request_permission` can block the turn forever. Mitigation: timeout plus cancel-on-session-stop as described in §6.3.
6. **Session ID mismatch.** `--list` IDs and ACP UUIDs are different namespaces. Mitigation: never pass `--list` IDs to `session/load`; maintain own index of ACP session IDs and cwd.
7. **Security boundary.** Doubao ACP runs tools with the host user's privileges; approval prompts are the only guardrail. The bridge must not auto-approve, must not advertise capabilities it cannot enforce, and must confine any filesystem callbacks to `cwd`. Prompt data is sent to Doubao cloud by the CLI.
8. **Working directory semantics.** `session/load` requires the original cwd; moving or deleting the workspace makes the session unusable. Persist cwd and surface a clear error.

---

## 9. Implementation plan

### Phase 0 — Protocol spike (must pass before coding the bridge)

On the target Windows machine:

1. Install `@bytedance/doubao-cli` and complete `doubao login`; confirm `doubao auth status --verify` exits 0.
2. Launch `doubao acp serve`; record:
   - `initialize` result (capabilities, protocol version);
   - `session/new` result (`sessionId`, `availableModes`, `configOptions`);
   - `session/list` page shape;
   - a prompt that triggers `session/request_permission` (for example write outside workspace) and capture the exact request;
   - `session/cancel` timing and response;
   - an `elicitation/create` request shape;
   - `session/load` replay sequence and cwd enforcement;
   - whether a session created by the desktop/cloud `--list` can be loaded through ACP by any ID.
3. Decision gate: if ACP works on Windows, proceed. If not, evaluate stream-json fallback and downgrade approval support explicitly.

Deliverable: a captured fixture set under `doubao-plugin/test/fixtures/` (redacted) used by automated tests.

### Phase 1 — MVP bridge

- `doubao-plugin/` package with `src/acp-client.js`, `src/bridge.js`, `src/server.js`, `src/index.js`.
- Implement `listProjects`, `getSessionDetail`, `createSession`, `sendPrompt`, `cancelSession`, `getSessionCapabilities`, `onSseEvent`.
- Stream text/thinking/tool calls; queue prompts; restart/resume via `session/load`.
- Scripted fake ACP server tests for event projection, replay dedupe, cold resume, child crash and cancellation.
- Add `doubao` backend to `agent-gateway` plus tests and docs.

### Phase 2 — Approvals, questions and modes

- Implement inbound `session/request_permission` → existing approval card → JSON-RPC response.
- Capture and implement `elicitation/create` → existing question card.
- Implement `session/set_mode` using advertised modes; map capability DTO fields.
- Add timeout/cancellation handling for pending requests.

### Phase 3 — Polish

- Model/effort selection via `session/set_config_option` if the CLI advertises it.
- Slash command and Skill completion from `available_commands_update`.
- Health reporting (`auth status`, CLI version, ACP initialize status), docs in README.md / README.zh-CN.md / server README, and `agent-gateway/README.md`.

### Acceptance criteria

- Android Agent tab with `AGENT_BACKEND=doubao` can list ACP sessions, open a session, stream a reply with tool cards, send a queued follow-up, stop a running turn, and approve or reject a `session/request_permission` prompt.
- `agent-gateway` routes `/api/v1/dsh/*` to the Doubao bridge without Android or Go changes.
- Automated tests use a fake ACP server and cover the failure modes in §8.
- Known gaps (desktop history, steering, image output, usage) are documented in the UI capability flags and README.

---

## 10. Implementation status (2026-12-21)

### Phase 0 — verified against the live CLI (Windows, logged-in)

- `@bytedance/doubao-cli@2.41.1` installs cleanly on Windows x64 (`doubao auth status --verify` returns 0) and `doubao acp serve` performs a real ACP handshake.
- Raw transcripts were captured with `doubao-plugin/scripts/acp-probe.mjs` and `scripts/acp-probe-extra.mjs`; the redacted sample is `doubao-plugin/test/fixtures/live-acp-2.41.1.json`.
- Confirmed protocol facts:
  - `initialize` → `protocolVersion: 1`, `agentCapabilities.loadSession: true`, `sessionCapabilities.list: {}`, `authMethods: []`.
  - `session/new` / `session/load` → `modes` (`default`, `auto`, `bypass_permissions`, `plan`) and `configOptions` (`_permissions`, `model`, `effort`); no top-level `sessionId` in `session/load` replies.
  - `session/list` → `{ sessions: [{ sessionId, cwd, title, updatedAt }] }`; `updatedAt` is an ISO-8601 string and `createdAt` is absent. `cwd` is not required.
  - `session/set_mode` works for all advertised modes and triggers `current_mode_update` + `config_option_update`; `session/set_config_option` handles `_permissions` / `effort`; `session/set_model` switches models (verified, not yet exposed in the UI).
  - Live `session/prompt` emits no `user_message_chunk`; only `session/load` replay does.
  - Tool updates use `status: pending|in_progress|completed`, `rawInput`, `rawOutput` and `content: [{ type: "content", content: { type: "text", text } }]`.
  - `session/request_permission` was observed with only `allow_once` / `reject_once` (`optionId` and `kind` both set). No always-allow option was offered in the default permission mode.
  - `session/cancel` notification settles `session/prompt` with `stopReason: "cancelled"`.
  - `elicitation/create` was not triggered by a prompt requesting a structured question; the exact live request shape is still unverified.

### Phase 1 + Phase 2 — implemented and live-verified

- `doubao-plugin/` (`acp-client.js`, `bridge.js`, `server.js`, `index.js`, `README.md`) exposes `/api/v1/doubao/*` and `/api/v1/dsh/*` on `127.0.0.1:12546` by default.
- ACP stdio client resolves Windows `.cmd` npm shims to their Node entry point, demultiplexes responses/notifications/inbound requests, bounds stderr, and reaps child trees on close.
- Per-session `doubao acp serve` runtimes resume via `session/load` with the original `cwd`; session metadata is cached in `~/.aidevmob/doubao-sessions.json` (mode `0600`, never prompts).
- Timeline projection, approval/question endpoints, mode switching, slash command execution, idle reaping, approval timeout (10 min default), cancellation, and crash recovery are implemented.
- Fixes derived from live traffic: ISO-8601 timestamp parsing and `createdAt` fallback; real `modes` / `configOptions` handling; plan kept orthogonal to the permission preset (plan hidden from the preset list, previous preset restored on exit); local user-message injection because live prompts omit `user_message_chunk`; `activeStream: null` to avoid double-rendering streamed chunks in the polling UI; session titles synced from `session/list`.
- `agent-gateway` accepts `AGENT_BACKEND=doubao` and `DOUBAO_UPSTREAM` (default `http://127.0.0.1:12546`), with `/api/v1/doubao/*` alias rewriting.
- Live end-to-end run (`scripts/acp-e2e.mjs`): list projects → create session → prompt → approve a real `Write` permission → file written → timeline contains user message, tool call and reply → title/timestamp synced → `auto`/`plan` mode switches all succeeded.
- Tests: `doubao-plugin` 15/15 (9 scripted + 6 fixture-driven live-protocol tests), `agent-gateway` 6/6, `workbuddy-plugin` 1/1.

### Remaining gaps / follow-ups

1. `elicitation/create` schema still needs a live sample; the handler follows the ACP/MCP `requestedSchema` shape.
2. Model and reasoning-effort switching work at the protocol level (`session/set_model`, `session/set_config_option`) but are not yet exposed in the Android UI or bridge routes.
3. Every session owns its own `doubao acp serve` process (initialize can take a couple of seconds, first launch longer); idle reaping mitigates this. Whether multiple sessions can safely share one process is untested.
4. "Always allow" approval cannot be expressed when the CLI only offers `allow_once`; the bridge falls back to `allow_once`.
5. Existing Doubao desktop/cloud history remains out of scope (`doubao --list` IDs are not ACP session IDs).
6. Live verification was done on Windows x64 only; Linux/macOS remain unverified against 2.41.x.

## 11. References

- Doubao Work docs — Doubao CLI quick start: https://doubao.com/work/docs/zh-cn/doubao-cli
- npm — `@bytedance/doubao-cli`: https://www.npmjs.com/package/@bytedance/doubao-cli
- Paseo Doubao CLI plugin (ACP vs stream-json, limitations): https://paseo.sh/zh-CN/plugins/exposir/doubao-cli
- codex-host Doubao harness integration: https://github.com/BytePioneer-AI/codex-host/blob/HEAD/docs/harnesses/doubao/doubao-harness-integration.md
- codex-host Doubao capabilities notes: https://github.com/LIBERSEEK/BOFT-CLI/blob/main/packages/adapters/doubao/CAPABILITIES.md
- dsh-cliworker native protocol notes (stream-json, permissions, Windows): https://github.com/superwheel/dsh-cliworker-now/blob/main/doc/protocols/doubao-protocol.md
- lobehub PR #23875 Doubao stream adapter: https://github.com/lobehub/lobehub/pull/23875
- ACP tool calls and permission requests: https://agentclientprotocol.com/protocol/tool-calls
- ACP session setup: https://agentclientprotocol.com/protocol/session-setup

# DeepSeek Harness Integration with AiDevMob Design Specification

**Date:** 2026-11-30  
**Topic:** DeepSeek Harness (`~/work/deepseek-harness`) Plugin & Android Native Client Integration for `ai-mob-dev`

---

## 1. Goal & Scope

### Completion work agreed on 2026-11-30

The follow-up implementation closes the four gaps found in the integration audit.
The existing REST routes and Android endpoint settings remain compatible.

- Prompt admission passes an explicit cancellation signal to the current host's
  `sessionController.prompt(request, signal)`, including the first prompt of a new session.
- The bridge folds `agent/assistant-stream` start/chunk/end frames into the existing
  `activeStream` DTO. Attempt identity and dense indexes prevent mixing retries or
  replaying duplicate chunks; durable settlement and agent disposal clear transient state.
  Android keeps its existing foreground polling transport; SSE remains available to other clients.
- The bridge joins `user-questions/request`, exposes a pending call, and races mobile
  answers with downstream answerers. Abort, timeout, downstream completion, and plugin
  disposal remove the pending call and settle its promise. Timed waits keep the host's
  deadline; this iteration does not claim or pause their countdown on behalf of an idle phone.
  Continued questions use the host's `userQuestions.answer` API. Stale calls fail with
  an explicit error rather than being converted into unrelated steer messages.
- Answers must name every question exactly once. Validate option membership,
  single/multiple selections, optional `custom` text, and approval intent restrictions.
  Preserve question `detail` and `intent` so the phone shows the scope being approved.
- Android presents the full question batch in a scrollable form with single/multiple
  selection and free-text answers. Polling and Activity recreation preserve drafts;
  one submit sends the whole batch. Approval-intent cards only offer declared actions.
  Rejected/stale submissions remain visible as errors instead of appearing successful.

No persistence migration or new network trust boundary is introduced. Existing bearer
authentication applies to all interaction endpoints; answers stay scoped to the requested
session and call. Validation covers host-shaped prompt signatures, dense live frames,
question races/abort/stale/continued states, answer validation, Android form encoding and
draft behavior, and Go proxy POST/SSE forwarding. Android compilation and available local
tests are required; device-only acceptance is reported separately when no device is attached.

Files to change: `dsh-plugin/src/bridge.js`, small stream/question helper modules,
`dsh-plugin/test/server.test.mjs`, `app/.../dsh/{DshModels,DshApiClient,DshQuestionDraft}.kt`,
`app/.../ui/DshSessionActivity.kt`, the session layout and English/Chinese strings,
focused Android unit tests, `app/build.gradle.kts`, Go proxy tests, plugin/README usage
documentation, and the implementation plan. No host source, global installation,
release, commit, or push is part of this completion slice.

Enable `ai-mob-dev` to act as a native mobile client for `deepseek-harness` (`dsh`):
1. **Maintain a `deepseek-harness` plugin in `ai-mob-dev` (`dsh-plugin/`)** and link/install it into `~/work/deepseek-harness`.
2. **Expose a Mobile REST & SSE API** from `dsh-plugin` (and proxy it seamlessly through `aidevmob-server` on port `12541`, while also being directly accessible on port `12543`) so the phone only needs one FRPC tunnel or endpoint.
3. **Register `aidevmob-server`'s MCP server** (`http://127.0.0.1:12542/mcp`) into `deepseek-harness` via `ctx.mcpManager` when available, allowing agents to register web previews and report logs/artifacts.
4. **Provide Native Android UI in `ai-mob-dev` (`app/`)**:
   - Browse all `deepseek-harness` projects (workspaces) and ungrouped sessions, with live status indicators (running, awaiting approval/question, idle).
   - Create new sessions in any project.
   - View real-time session progress: user prompts, assistant reasoning/thinking, assistant markdown replies, live streaming chunks, and tool calls/results.
   - Interact directly from the phone: send prompts (`queue` or `steer`), cancel a running turn, approve/reject tool approval requests, and answer `ask_user_question` prompts.

---

## 2. System Architecture

```
+-------------------------------------------------------------------+
| Android App (ai-mob-dev)                                          |
|  - MainActivity -> Bottom Nav "Agent" Tab (DshProjectListFragment)|
|  - DshSessionActivity (Conversation progress, input, approvals)   |
|  - DshApiClient (HTTP/JSON via FRPC Tunnel or direct Host:Port)   |
+---------------------------------+---------------------------------+
                                  | FRPC Tunnel (e.g. 127.0.0.1:localPort)
                                  v
+-------------------------------------------------------------------+
| aidevmob-server (Go, 127.0.0.1:12541 API / 127.0.0.1:12542 MCP)   |
|  - Proxies /api/v1/dsh/* -> dsh-plugin (127.0.0.1:12543)          |
|  - Exposes MCP tools (register_preview, report_artifact, etc.)    |
|  - Proxies /{app_name}/{port}/* -> local web servers              |
+---------------------------------+---------------------------------+
                                  | HTTP (127.0.0.1:12543) & MCP (12542)
                                  v
+-------------------------------------------------------------------+
| DeepSeek Harness Host + @aidevmob/dsh-plugin (dsh-plugin/)        |
|  - Reads Workspaces & Sessions (workspaceRegistry, sessionQuery)  |
|  - Drives Sessions (sessionController / agents / sessions)        |
|  - Intercepts Approvals (approval/request) & Questions            |
|  - Registers aidevmob MCP into mcpManager + systemPrompt          |
+-------------------------------------------------------------------+
```

---

## 3. Component Design

### 3.1 `dsh-plugin/` (`@aidevmob/dsh-plugin`)

Located at `/Users/wanghuacheng/work/ai-mob-dev/dsh-plugin`.

#### Package Structure
- `package.json`: Declares `@aidevmob/dsh-plugin` with `dsh.bundle.patch: "./cordis.patch.yml"`.
- `cordis.patch.yml`: Inserts `id: aidevmob`, `name: '@aidevmob/dsh-plugin'`.
- `src/index.ts`: Cordis plugin entry point.
- `src/server.ts`: Lightweight Node `http.Server` (default `127.0.0.1:12543`, configurable via `apiAddr` / `apiToken`) serving `/api/v1/dsh/*`.
- `src/bridge.ts`: Adapter layer over DeepSeek Harness services (`sessionController`, `workspaceController`, `workspaceRegistry`, `sessions`, `agents`, `sessionQuery`, `approval`, `userQuestions`, `mcpManager`, `systemPrompt`).
- `scripts/link-dsh.sh`: Helper script that builds `dsh-plugin` and links/enables it in `~/work/deepseek-harness`.

#### HTTP Endpoints (`/api/v1/dsh/*`)
1. `GET /api/v1/dsh/healthz`
   - Returns `{ "status": "ok", "version": "0.1.0" }`.
2. `GET /api/v1/dsh/projects`
   - Lists workspaces from `workspaceRegistry.list()` (or `workspaceController`), plus ungrouped sessions.
   - Each workspace contains `{ id, title, path, sessions: SessionSummaryDto[] }`.
   - Each `SessionSummaryDto` contains:
     - `sessionId`, `title`, `cwd`, `workspaceId`, `createdAt`, `updatedAt`
     - `running`: boolean
     - `pendingApprovalCount`: number
     - `pendingQuestionCount`: number
     - `lastMessagePreview`: string
3. `POST /api/v1/dsh/sessions`
   - Request body: `{ "workspaceId"?: string, "cwd"?: string, "title"?: string, "prompt"?: string }`
   - Creates a new session via `sessionController.create(...)` (or `agents.create(...)`); if `prompt` is provided, immediately submits the first prompt.
   - Returns `{ "sessionId": string }`.
4. `GET /api/v1/dsh/sessions/:sessionId`
   - Query params: `afterSeq` (optional integer, default `-1`).
   - Returns:
     - `session`: `{ sessionId, title, cwd, createdAt, updatedAt, running, cursor }`
     - `items`: normalized timeline items (`user_message`, `assistant_message`, `tool_call`, `tool_result`, `system_notice`) with `seq`, `timestamp`, `role`, `text`, `thinking`, `toolCalls`, `toolResult`, `isStreaming`.
     - `activeStream`: current in-progress streaming text/thinking from `assistant/stream` if the session is actively generating.
     - `queue`: pending queued/steering messages in the agent's inbox.
     - `pendingApprovals`: list of active approval requests waiting on user decision (`{ id, toolName, callId, reason, createdAt }`).
     - `pendingQuestions`: list of active or continued `ask_user_question` requests waiting on user answer (`{ callId, questions: [{ id, header, question, multiSelect, options }] }`).
5. `POST /api/v1/dsh/sessions/:sessionId/prompt`
   - Request body: `{ "text": string, "mode"?: "queue" | "steer", "requestId"?: string }`
   - Sends prompt to the session via `sessionController.prompt(...)` (or resumes cold session via `agents.resume` / `sessionController` and enqueues/steers the user message).
6. `POST /api/v1/dsh/sessions/:sessionId/cancel`
   - Cancels the active turn on the session via `sessionController.cancel(...)` or `agent.cancel()`.
7. `POST /api/v1/dsh/sessions/:sessionId/approval`
   - Request body: `{ "approvalId": string, "decision": "allowed-once" | "rejected" }`
   - Resolves the pending mobile approval promise registered in the `approval/request` waterfall.
8. `POST /api/v1/dsh/sessions/:sessionId/question`
   - Request body: `{ "callId": string, "answers": [{ "id": string, "selected"?: string[], "customText"?: string }] }`
   - Submits the answer to a foreground question wait or calls `userQuestions.answer(agent, callId, { answers })`.

### 3.2 `server/` (`aidevmob-server` Go Gateway Extension)

- Add `--dsh-addr` flag to `cmd/aidevmob-server/main.go` (default `127.0.0.1:12543`).
- In `internal/server/api.go`, route `/api/v1/dsh` and `/api/v1/dsh/*` through a reverse proxy to `http://<dsh-addr>/api/v1/dsh/*`.
- This allows the Android app to connect to either `aidevmob-server` (`12541`) or `dsh-plugin` (`12543`) interchangeably using the exact same `/api/v1/dsh/*` paths.

### 3.3 Android Client (`app/`)

1. **Bottom Navigation (`res/menu/bottom_nav_menu.xml` & `MainActivity.kt`)**:
   - Add `navAgent` item ("Agent" / "项目") to `bottom_nav_menu.xml`.
   - `MainActivity` switches to `DshProjectListFragment` when `navAgent` is selected.
2. **Endpoint Configuration & Discovery (`dsh/DshClientConfig.kt` & `dsh/DshApiClient.kt`)**:
   - Allows selecting an existing FRPC tunnel (automatically using `127.0.0.1:<tunnel.localPort>` and starting the tunnel via `TunnelGate` if not running!) or entering a custom `host:port` (e.g., `127.0.0.1:12541` or `127.0.0.1:12543`) and optional bearer token.
   - `DshApiClient`: Uses `HttpURLConnection` (zero new heavy third-party dependencies, matching `UpdateChecker.kt`) to call `/api/v1/dsh/*` endpoints on background threads.
3. **Projects & Sessions Screen (`ui/DshProjectListFragment.kt`, `ui/DshProjectAdapter.kt`)**:
   - Toolbar / header with endpoint selector (pick tunnel or custom host:port), status indicator, and refresh button.
   - RecyclerView showing projects (workspaces) and their sessions, plus an "Ungrouped" section if any.
   - Each project header has a `+ New Session` button to start a new conversation in that project directory.
   - Auto-polls every 3 seconds while visible to keep session running states and latest message previews fresh.
4. **Session Progress & Interaction Screen (`ui/DshSessionActivity.kt`, `ui/DshTimelineAdapter.kt`)**:
   - Top bar showing session title, project path (`cwd`), running status badge, and a "Stop" button when `running == true`.
   - RecyclerView rendering timeline items:
     - **User message**: Right-aligned or distinct accent card.
     - **Assistant message**: Left-aligned card with collapsible thinking/reasoning section and Markdown-rendered body (reusing `MarkdownRenderer`).
     - **Live streaming item**: Appended at the bottom while the assistant is actively streaming tokens.
     - **Tool call / result card**: Compact card showing tool name, arguments summary, and status/output.
   - **Interactive Approval / Question Banner**:
     - Shown above the input bar whenever `pendingApprovals` or `pendingQuestions` is non-empty.
     - For approvals: Displays tool name + reason, with "Allow Once" and "Reject" buttons.
     - For questions: Displays question text, option chips/buttons, or custom text reply dialog.
   - **Bottom Composer Bar**:
     - Multi-line `EditText` for prompt input.
     - When session is idle: "Send" button (`mode = "queue"`).
     - When session is running: "Steer (插话)" button (`mode = "steer"`) and "Queue (排队)" button (`mode = "queue"`).

---

## 4. Error Handling & Edge Cases

- **Tunnel Not Running**: When the user selects an FRPC tunnel in the Agent tab, `TunnelGate.ensureRunning(...)` automatically starts the tunnel before making HTTP requests, matching `TerminalActivity` behavior.
- **DSH Not Running / Unreachable**: Clear status banner in `DshProjectListFragment` with retry button and endpoint settings dialog.
- **Cold Sessions**: If a session in `deepseek-harness` is persisted on disk but not currently active in `ctx.agents`, `dsh-plugin` reads its history via `ctx.sessionQuery.observeSession` (or `sessionController`) and wakes it via `sessionController.prompt` when the user sends a message.
- **Concurrent Approval Answerers**: In `deepseek-harness`, `approval/request` is a waterfall. When the Web UI is also open, `dsh-plugin` registers an answerer that races with or provides mobile approval when no desktop UI claims it, or exposes pending approval requests and settles them cleanly when the user taps Allow/Reject on the phone.

---

## 5. Testing & Verification Plan

1. **`dsh-plugin` Unit & Integration Tests**:
   - Test the HTTP API server endpoints (`/api/v1/dsh/healthz`, `/projects`, `/sessions`, `/prompt`, `/cancel`, `/approval`, `/question`) against a mock or real Cordis context.
   - Link `dsh-plugin` into `~/work/deepseek-harness` and verify `dsh` loads the plugin cleanly.
2. **`aidevmob-server` Go Tests**:
   - Add unit tests in `server/internal/server/server_test.go` verifying `/api/v1/dsh/*` proxying to the upstream DSH plugin server.
   - Run `go test ./...` and `go vet ./...`.
3. **Android App Build & Verification**:
   - Verify Kotlin compilation and resource linking (`./gradlew compileDebugKotlin` / `./gradlew assembleDebug`).

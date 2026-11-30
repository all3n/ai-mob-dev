# DeepSeek Harness Integration Implementation Plan

## Completion slice (2026-11-30)

Authorized by the user's request to complete the audited integration. Detailed behavior
and boundaries are in the design spec's "Completion work agreed on 2026-11-30" section.

- [x] Add regression tests against the current host prompt/stream/question contracts.
- [x] Fix prompt admission and implement transient stream lifecycle handling.
- [x] Implement blocking/continued questions, answer validation and cancellation cleanup.
- [x] Implement Android batch answers, persistent drafts, details and error handling.
- [x] Verify Node tests, Go tests/vet and POST/SSE forwarding, Android unit tests/build.
- [x] Update completion evidence and document remaining device acceptance limits.

### Verification & Acceptance Notes (2026-11-30)

- **Node (`dsh-plugin`)**: `node --test dsh-plugin/test/server.test.mjs` — 9/9 passing (covers host `sessionController.prompt(req, signal)`, dense `agent/assistant-stream` frames + disposal/settlement cleanup, batch `user-questions/request`, `continued` questions via `userQuestions.answer`, approval-intent declared-action restrictions, and abort/race cleanup).
- **Go (`server/`)**: `gofmt -l .` clean, `go test -race ./...` and `go vet ./...` passing (includes `POST /api/v1/dsh/*` auth/status/body passthrough and unbuffered `FlushInterval = -1` SSE streaming).
- **Android (`app/`)**: `./gradlew testDebugUnitTest assembleDebug compileDebugAndroidTestKotlin` passing (covers `DshJsonCodec`, `DshQuestionDraftStore` single/multi/custom/approval validation and recreation persistence, `DshApiClient` batch HTTP transport & 409 stale error surfacing, scrollable `MaxHeightScrollView` interaction card, collapsible thinking/tool cards, and `FastScrollHandle` integration).
- **Device acceptance boundary**: No physical Android device or running emulator was attached locally (`adb devices` empty), so `connectedDebugAndroidTest` / live phone UI touch walkthrough remains to be exercised on device or PR emulator CI.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `@aidevmob/dsh-plugin` Cordis plugin to link `~/work/deepseek-harness` with `ai-mob-dev`, extend `aidevmob-server` to proxy DSH endpoints, and add native Android screens in `ai-mob-dev` to view project/session progress and interact with DeepSeek Harness sessions from the phone.

**Architecture:**
1. `dsh-plugin/` (`@aidevmob/dsh-plugin`) mounts inside DeepSeek Harness (`dsh`), exposes a mobile-friendly HTTP/JSON + SSE API on `127.0.0.1:12543` under `/api/v1/dsh/*` (covering projects, sessions, session events/stream, prompt queue/steer, cancel, approvals, and user questions), and optionally registers `aidevmob-server` (`127.0.0.1:12542/mcp`) with `ctx.mcpManager`.
2. `server/` (`aidevmob-server`) proxies `/api/v1/dsh/*` on port `12541` to `127.0.0.1:12543`, so the phone only needs one FRPC tunnel (`12541`) or direct connection (`12541` / `12543`).
3. `app/` (Android app) adds a bottom-nav "Agent" tab (`DshProjectListFragment`) and session interaction screen (`DshSessionActivity`) to browse projects/sessions, render live conversation progress (user prompts, thinking, markdown responses, tool calls, streaming output), send prompts (`queue`/`steer`), cancel turns, and answer approvals/questions.

**Tech Stack:** TypeScript / Node.js `node:http` (Cordis plugin for `deepseek-harness`), Go 1.22 (`aidevmob-server`), Kotlin / Android ViewBinding / Material 3 (`ai-mob-dev` Android client).

---

### Task 1: Implement `@aidevmob/dsh-plugin` in `dsh-plugin/` and link to `~/work/deepseek-harness`

**Files:**
- Create: `dsh-plugin/package.json`
- Create: `dsh-plugin/cordis.patch.yml`
- Create: `dsh-plugin/src/index.js`
- Create: `dsh-plugin/src/bridge.js`
- Create: `dsh-plugin/src/server.js`
- Create: `dsh-plugin/test/server.test.mjs`
- Create: `scripts/link_dsh.sh`

- [x] **Step 1: Write `dsh-plugin` tests (`dsh-plugin/test/server.test.mjs`)**
  Test `/api/v1/dsh/healthz`, `/api/v1/dsh/projects`, `/api/v1/dsh/sessions`, `/api/v1/dsh/sessions/:id`, `/api/v1/dsh/sessions/:id/prompt`, `/api/v1/dsh/sessions/:id/cancel`, `/api/v1/dsh/sessions/:id/approval`, `/api/v1/dsh/sessions/:id/question` against a mock DSH `ctx`.
- [x] **Step 2: Implement `dsh-plugin/src/bridge.js`, `dsh-plugin/src/server.js`, and `dsh-plugin/src/index.js`**
  Implement pure ESM Node modules (no build step required, works directly in Node 22/24+ and `dsh` runtime resolution) that adapt `ctx.sessionController`, `ctx.workspaceRegistry`, `ctx.sessions`, `ctx.agents`, `ctx.sessionQuery`, `ctx.sessionProjections`, `ctx.approval`, `ctx.userQuestions`, and `ctx.mcpManager`.
- [x] **Step 3: Run Node tests (`node --test dsh-plugin/test/server.test.mjs`)**
  Verify all endpoints pass.
- [x] **Step 4: Create `scripts/link_dsh.sh` and link plugin to `~/work/deepseek-harness` / `~/.dsh`**
  Verify `dsh` config dump loads `@aidevmob/dsh-plugin` cleanly.

---

### Task 2: Extend `aidevmob-server` (`server/`) to proxy `/api/v1/dsh/*`

**Files:**
- Modify: `server/cmd/aidevmob-server/main.go`
- Modify: `server/internal/server/api.go`
- Modify: `server/internal/server/server_test.go`
- Modify: `server/README.md`

- [x] **Step 1: Add failing test in `server/internal/server/server_test.go`**
  Test that `GET /api/v1/dsh/projects` and `POST /api/v1/dsh/sessions/s1/prompt` on `aidevmob-server` proxy to the configured DSH upstream address and preserve status codes, headers, and bodies.
- [x] **Step 2: Implement DSH reverse proxy in `server/internal/server/api.go` and `--dsh-addr` flag in `server/cmd/aidevmob-server/main.go`**
  Default `--dsh-addr` to `127.0.0.1:12543`. Route `/api/v1/dsh` and `/api/v1/dsh/*` to the DSH upstream.
- [x] **Step 3: Run `go test ./...` and `go vet ./...` in `server/`**
  Verify all Go tests pass.

---

### Task 3: Add Android DSH API Client & Models (`com.devhc.aidevmob.dsh`)

**Files:**
- Create: `app/src/main/java/com/devhc/aidevmob/dsh/DshModels.kt`
- Create: `app/src/main/java/com/devhc/aidevmob/dsh/DshApiClient.kt`
- Modify: `app/src/main/java/com/devhc/aidevmob/settings/AppSettings.kt`

- [x] **Step 1: Define data models in `DshModels.kt`**
  Models for `DshProject`, `DshSessionSummary`, `DshSessionDetail`, `DshTimelineItem`, `DshToolCall`, `DshPendingApproval`, `DshPendingQuestion`, `DshQuestionItem`, `DshQuestionOption`, `DshQueuedMessage`.
- [x] **Step 2: Add DSH endpoint settings in `AppSettings.kt`**
  Store `dshTunnelId: String?`, `dshHost: String` (default `127.0.0.1`), `dshPort: Int` (default `12541`), `dshToken: String?`.
- [x] **Step 3: Implement `DshApiClient.kt`**
  Ensure tunnel is started via `TunnelGate.awaitRunning` if `dshTunnelId` is set, then perform HTTP GET/POST calls to `/api/v1/dsh/*` and parse JSON via `org.json`.

---

### Task 4: Build Android Native Projects & Sessions UI (`DshProjectListFragment` & `DshSessionActivity`)

**Files:**
- Create: `app/src/main/res/drawable/ic_tab_agent.xml`
- Create: `app/src/main/res/layout/fragment_dsh_project_list.xml`
- Create: `app/src/main/res/layout/item_dsh_project_header.xml`
- Create: `app/src/main/res/layout/item_dsh_session.xml`
- Create: `app/src/main/res/layout/dialog_dsh_endpoint.xml`
- Create: `app/src/main/res/layout/dialog_dsh_new_session.xml`
- Create: `app/src/main/res/layout/activity_dsh_session.xml`
- Create: `app/src/main/res/layout/item_dsh_timeline.xml`
- Create: `app/src/main/java/com/devhc/aidevmob/ui/DshProjectAdapter.kt`
- Create: `app/src/main/java/com/devhc/aidevmob/ui/DshProjectListFragment.kt`
- Create: `app/src/main/java/com/devhc/aidevmob/ui/DshTimelineAdapter.kt`
- Create: `app/src/main/java/com/devhc/aidevmob/ui/DshSessionActivity.kt`
- Modify: `app/src/main/res/menu/bottom_nav_menu.xml`
- Modify: `app/src/main/res/values/strings.xml`
- Modify: `app/src/main/res/values-zh/strings.xml`
- Modify: `app/src/main/AndroidManifest.xml`
- Modify: `app/src/main/java/com/devhc/aidevmob/ui/MainActivity.kt`

- [x] **Step 1: Add resources (`ic_tab_agent.xml`, layouts, `strings.xml`, `values-zh/strings.xml`, `bottom_nav_menu.xml`)**
- [x] **Step 2: Implement `DshProjectAdapter.kt` and `DshProjectListFragment.kt`**
  Support listing projects & sessions, endpoint configuration dialog (select FRPC tunnel or custom host/port/token), creating new session in a project, pull-to-refresh, and auto-polling.
- [x] **Step 3: Implement `DshTimelineAdapter.kt` and `DshSessionActivity.kt`**
  Render user prompts, collapsible assistant thinking, Markdown assistant replies, live streaming indicator, tool calls/results, pending approval/question cards, and bottom composer (Send / Steer / Queue / Stop).
- [x] **Step 4: Wire `DshProjectListFragment` into `MainActivity.kt` and register `DshSessionActivity` in `AndroidManifest.xml`**
- [x] **Step 5: Compile and verify Android build (`./gradlew compileDebugKotlin`)**

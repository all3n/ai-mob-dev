# DeepSeek Harness Slash Commands, Mode Switching & Approvals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add full Slash Command & Skill discovery/execution, Permission Preset + Plan Mode switching, and prepend-waterfall rich Tool Approvals to `@aidevmob/dsh-plugin` and the Android client.

**Architecture:** `@aidevmob/dsh-plugin` registers `approval/request` and `user-questions/request` with `{ prepend: true, global: true }` so mobile and desktop race cleanly without desktop starving mobile, correlates `tool/call` arguments into `pendingApprovals`, folds `command/run`+`command/done` into timeline items, and exposes `/capabilities`, `/command`, and `/mode` under `/api/v1/dsh/sessions/:id/*`. The Android app adds a mode control strip (Permission Preset selector + Plan Mode toggle), a live `/` autocomplete popup over the composer, command timeline cards, and rich tool-argument previews in approval cards.

**Tech Stack:** Node.js ESM (`dsh-plugin/`), Go 1.22 (`server/`), Kotlin / Material 3 / ViewBinding / JUnit 4 (`app/`).

---

### Task 1: Upgrade `@aidevmob/dsh-plugin` for Prepend Approvals, Slash Commands/Skills, and Mode Switching

**Files:**
- Create: `dsh-plugin/src/commands.js`
- Modify: `dsh-plugin/src/bridge.js`
- Modify: `dsh-plugin/src/server.js`
- Modify: `dsh-plugin/package.json`
- Test: `dsh-plugin/test/server.test.mjs`

- [x] **Step 1: Add failing tests in `dsh-plugin/test/server.test.mjs`**
  Cover:
  1. `approval/request` prepended ahead of a non-delegating downstream Desktop listener, exposing correlated `tool/call` `arguments` and `displayReason`.
  2. `GET /api/v1/dsh/sessions/:id/capabilities` returning `commands` (with Chinese aliases), `skills`, `permissionCatalog`, and `planMode`.
  3. `POST /api/v1/dsh/sessions/:id/command` and `/prompt` slash interception (including Chinese alias `/计划` and `/compact`), plus `command/run` + `command/done` timeline folding.
  4. `POST /api/v1/dsh/sessions/:id/mode` switching `permissionPreset` (routing through `approval.setPolicy`) and toggling `planMode`.

- [x] **Step 2: Run `node --test dsh-plugin/test/server.test.mjs` to confirm RED**

- [x] **Step 3: Implement `dsh-plugin/src/commands.js`, `dsh-plugin/src/bridge.js`, and `dsh-plugin/src/server.js`**
  - Add built-in command alias resolution (`goal`/`目标`, `plan`/`计划`, `feedback`/`反馈`, `compact`/`压缩`, `permission`/`权限`, `export`/`导出`) and command line parsing in `dsh-plugin/src/commands.js`.
  - Register `approval/request` and `user-questions/request` with `{ prepend: true, global: true }` in `bridge.js`, correlate `callId` -> `tool/call` arguments, fold `command/run` + `command/done` into `kind: 'command'` items, read `permissionPreset` + `planMode` in `getSessionDetail`, and implement `getSessionCapabilities`, `executeCommand`, and `setSessionMode`.
  - Expose `GET /capabilities`, `POST /command`, and `POST /mode` in `server.js` and bump plugin version to `0.2.0`.

- [x] **Step 4: Run `node --test dsh-plugin/test/server.test.mjs` to confirm GREEN**

---

### Task 2: Add Android Slash Matcher, Capability/Mode Models, and API Client Support

**Files:**
- Create: `app/src/main/java/com/devhc/aidevmob/dsh/DshSlashMatcher.kt`
- Modify: `app/src/main/java/com/devhc/aidevmob/dsh/DshModels.kt`
- Modify: `app/src/main/java/com/devhc/aidevmob/dsh/DshJsonCodec.kt`
- Modify: `app/src/main/java/com/devhc/aidevmob/dsh/DshApiClient.kt`
- Test: `app/src/test/java/com/devhc/aidevmob/dsh/DshIntegrationTest.kt`

- [x] **Step 1: Add failing unit tests in `DshIntegrationTest.kt`**
  Cover `DshJsonCodec.parseCapabilities`, enhanced `parseSessionDetail` (`permissionPreset`, `planMode`, `command` items, `pendingApprovals` `arguments` + `displayReason`), `DshSlashMatcher.filter` (matching `/`, `/co`, `/压缩`, `/plan`), and `DshApiClient` calls to `/capabilities`, `/command`, and `/mode`.

- [x] **Step 2: Run `./gradlew :app:testDebugUnitTest` to confirm RED**

- [x] **Step 3: Implement models, codec, `DshSlashMatcher`, and `DshApiClient` methods**
  Add `getSessionCapabilities(sessionId)`, `executeCommand(sessionId, line)`, and `setSessionMode(sessionId, permissionPreset, planMode)` in `DshApiClient.kt`.

- [x] **Step 4: Run `./gradlew :app:testDebugUnitTest` to confirm GREEN**

---

### Task 3: Build Android Mode Control Bar, Slash Popup, Command Timeline, and Rich Approval UI

**Files:**
- Create: `app/src/main/res/layout/item_dsh_slash_suggestion.xml`
- Modify: `app/src/main/res/layout/activity_dsh_session.xml`
- Modify: `app/src/main/res/values/strings.xml`
- Modify: `app/src/main/res/values-zh/strings.xml`
- Modify: `app/src/main/java/com/devhc/aidevmob/ui/DshTimelineAdapter.kt`
- Modify: `app/src/main/java/com/devhc/aidevmob/ui/DshSessionActivity.kt`

- [x] **Step 1: Add English & Chinese string resources and layout views**
  Add `modeBar` (`buttonPermissionMode`, `buttonPlanMode`), `cardSlashPopup` (`recyclerSlashSuggestions`), and `buttonSlash` in `activity_dsh_session.xml`, plus `item_dsh_slash_suggestion.xml`.

- [x] **Step 2: Render `command` timeline items in `DshTimelineAdapter.kt`**
  Display `/command args` header and output/error status cleanly.

- [x] **Step 3: Wire mode switching, slash popup autocomplete, and rich approval arguments in `DshSessionActivity.kt`**
  - Load capabilities on session open (and refresh when session changes).
  - Show Permission Preset dialog with option descriptions and Plan Mode toggle button.
  - Filter slash suggestions live as user types `/...`; execute argument-free commands on tap or insert `/name ` for parameterized commands and skills.
  - Show localized `displayReason` and formatted `arguments` block in approval cards.

- [x] **Step 4: Run full verification, hot-reload local plugin, commit, tag, and push**
  Run `node --test dsh-plugin/test/server.test.mjs`, `cd server && go test -race ./... && go vet ./...`, `./gradlew :app:testDebugUnitTest :app:assembleRelease :app:compileDebugAndroidTestKotlin`, `./scripts/link_dsh.sh`, and push to GitHub.

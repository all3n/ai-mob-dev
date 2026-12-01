# DeepSeek Harness Slash Commands, Review Mode Switching & Approvals Design Specification

**Date:** 2026-12-01  
**Topic:** Full Slash Command & Skill Support, Permission/Plan Mode Switching, and Prepend-Waterfall Tool Approvals across `@aidevmob/dsh-plugin` and the `ai-mob-dev` Android Client

---

## 1. Goal & Scope

Extend both `@aidevmob/dsh-plugin` (`dsh-plugin/`) and the Android client (`app/`) so mobile users have complete parity with Desktop/Web DeepSeek Harness sessions for:

1. **Slash Commands & Skills (`/command` & `/skill`)**:
   - Discover all session-effective registered slash commands (`ctx.commands.list(agent)`, including built-in English/Chinese aliases such as `/plan` / `/计划`, `/permission` / `/权限`, `/compact` / `/压缩`, `/goal` / `/目标`, `/export` / `/导出`, `/feedback` / `/反馈`) and user-invocable skills (`ctx.sessionSkillCatalog.list({ sessionId }, signal)`).
   - Provide a live slash-autocomplete popup above the Android composer (triggered when typing `/` or tapping the `/` button), showing command/skill badges, argument hints, and descriptions.
   - Route slash invocations accurately: registered commands execute via `ctx.commands.execute(agent, canonicalLine, [], signal)` without polluting model prompts, and their `command/run` + `command/done` events render directly in the session timeline; skill invocations (`/skill-name ...`) route through `sessionController.prompt`.

2. **Review / Permission Mode Switching (`Permission Presets` + `Plan Mode`)**:
   - Expose the host's process-level `PermissionCatalog` (`ctx.permissionPresets.catalog()`) and per-session `permissionPreset` (`workspace-write`, `danger-full-access`, `auto`, `read-only`, or derived `custom`) alongside `planMode` (`{ available, active, pending }` from `ctx.planMode` / `plan` projection).
   - Support switching permission presets on both live and cold sessions (resuming via `sessionController.resolveAgent` when cold, applying preset via `permissionPresets`, and routing approval policy changes through `ctx.approval.setPolicy(agent, policy)` so the model receives the runtime policy-transition notice).
   - Support toggling Plan Mode (`ctx.planMode.set(agent, active)`) directly from a header chip on Android, seamlessly pairing with the `plan-review` approval card when `exit_plan_mode` runs.

3. **Dual-Surface Tool Approvals (`approval/request` & `user-questions/request`)**:
   - Register `approval/request` and `user-questions/request` listeners in `dsh-plugin` with `{ prepend: true, global: true }` so `dsh-plugin` sits ahead of the Desktop/Web Remote Event listener in the Cordis waterfall while still invoking `next()` concurrently. Either the phone or the desktop can approve/answer first without blocking the other.
   - Enrich `pendingApprovals` with correlated tool call `arguments` (resolved from the session's `tool/call` event by `callId`) and localized `displayReason`, and surface `approval/asked` + `approval/decided` outcomes on timeline items.
   - Render tool arguments in a styled monospace/code container inside the Android approval card so the user sees the exact shell command or file path before tapping Allow Once or Reject.

---

## 2. Protocol & API Additions (`/api/v1/dsh/*`)

All routes remain behind existing bearer token auth on `127.0.0.1:12543` and pass transparently through `aidevmob-server` (`127.0.0.1:12541/api/v1/dsh/*`).

### 2.1 Enhanced `GET /api/v1/dsh/sessions/:sessionId`
- `session` object adds:
  - `permissionPreset`: `string | null` (e.g. `"workspace-write"`, `"danger-full-access"`, `"auto"`, `"custom"`, or `null` if `permissionPresets` is not mounted)
  - `planMode`: `{ available: boolean, active: boolean, pending: boolean }`
- `items` timeline adds:
  - `kind: "command"` folded from `command/run` + `command/done` (`commandId`, `commandName`, `commandArgs`, `status`: `"running" | "success" | "error"`, `resultText`, `isError`)
  - Tool items correlate `approval/asked` + `approval/decided` when `callId` matches, or standalone `approval` notice items when `callId` is absent.
- `pendingApprovals` items add:
  - `arguments`: `string` (correlated from `tool/call` by `callId`, truncated to 2000 chars)
  - `displayReason`: `Record<string, string> | undefined` (localized reason map, e.g. `{ en, zh }`)

### 2.2 New `GET /api/v1/dsh/sessions/:sessionId/capabilities`
Returns available slash commands, skills, permission presets, and plan mode state for the session:
```json
{
  "commands": [
    {
      "name": "compact",
      "aliases": ["压缩"],
      "description": "Compact older conversation history",
      "inputHint": null
    },
    {
      "name": "plan",
      "aliases": ["计划"],
      "description": "Enter or leave plan mode",
      "inputHint": "[off|message]"
    }
  ],
  "skills": [
    {
      "name": "dsh-doc",
      "description": "DeepSeek Harness documentation reference",
      "whenToUse": "..."
    }
  ],
  "permissionCatalog": {
    "options": [
      { "value": "workspace-write", "name": "workspace-write", "description": "..." },
      { "value": "danger-full-access", "name": "danger-full-access", "description": "..." }
    ],
    "defaultPreset": "workspace-write",
    "currentValue": "workspace-write"
  },
  "planMode": {
    "available": true,
    "active": false,
    "pending": false
  }
}
```

### 2.3 New `POST /api/v1/dsh/sessions/:sessionId/command`
- Request: `{ "line": "/compact" }`
- Resolves English/Chinese built-in aliases (`计划` -> `plan`, `压缩` -> `compact`, `权限` -> `permission`, `目标` -> `goal`, `导出` -> `export`, `反馈` -> `feedback`) when no exact scoped command matches, wakes cold sessions via `sessionController.resolveAgent`, and runs `ctx.commands.execute(agent, resolvedLine, [], signal)`.
- Response: `{ "executed": true, "commandId": "...", "result": { "kind": "success" | "error", "text": "..." } }`.
- Additionally, `POST /api/v1/dsh/sessions/:sessionId/prompt` checks whether a leading `/token` matches a registered command in `ctx.commands` before sending to the LLM; if it matches, it executes via `executeCommand` automatically so typing `/compact` or `/plan` and tapping Send always runs the command handler instead of sending raw command text to the model.

### 2.4 New `POST /api/v1/dsh/sessions/:sessionId/mode`
- Request: `{ "permissionPreset"?: string, "planMode"?: boolean }`
- Wakes cold session via `sessionController.resolveAgent(sessionId)` if needed.
- If `permissionPreset` is provided: validates against `permissionPresets.names`, applies preset, and routes approval policy updates through `ctx.approval.setPolicy(agent, spec.approval)` (preserving model policy-change narration) or `permissionPresets.set(agent.session, preset)`.
- If `planMode` is provided: calls `ctx.planMode.set(agent, Boolean(planMode))`.
- Returns updated `{ "permissionPreset": ..., "planMode": { "available": ..., "active": ..., "pending": ... }, "planOutcome"?: "committed" | "queued" | "cancelled" | "noop" }`.

---

## 3. Android Architecture & Mobile UX (`app/`)

1. **Models & Codec (`DshModels.kt`, `DshJsonCodec.kt`, `DshApiClient.kt`)**:
   - Add `DshSlashEntry` (`kind`: `"command" | "skill"`, `name`, `aliases`, `description`, `inputHint`), `DshPermissionOption`, `DshPermissionCatalog`, `DshPlanModeState`, `DshSessionCapabilities`, `DshCommandResult`, and `DshModeUpdateResult`.
   - Extend `DshPendingApproval` with `arguments: String` and `displayReason: Map<String, String>`.
   - Extend `DshSessionDetail` with `permissionPreset: String?` and `planMode: DshPlanModeState`.
   - Add `DshSlashMatcher` helper (pure Kotlin, unit-tested) for filtering commands & skills by prefix/alias (`/` or `/压` matches `/compact`) and computing insertion text (`/compact` vs `/plan `).

2. **Mode Control Strip (`activity_dsh_session.xml` & `DshSessionActivity.kt`)**:
   - Compact horizontal bar directly below `topBar`:
     - **Permission Preset Chip/Button**: Displays localized summary (e.g. `权限: 需审批 (workspace-write)` / `权限: 免审批 (danger-full-access)` / `权限: 自动 (auto)`). Tapping opens a Material single-choice dialog listing each option's title and description; selecting an option calls `POST /mode`.
     - **Plan Mode Toggle Button**: Displays `Plan: 开启` / `Plan: 待生效` / `Plan: 关闭`. Tapping toggles `planMode` via `POST /mode`.

3. **Slash Command & Skill Popup (`activity_dsh_session.xml` & `DshSessionActivity.kt`)**:
   - `/` icon/text button at the start of `composerBar` inserts `/` (or toggles the popup) and focuses `editPrompt`.
   - Watching `editPrompt`: whenever text starts with `/` and the cursor is on the first token (or `/` was just typed), a bounded-height card (`cardSlashPopup`) appears above the composer showing matching `Command` and `Skill` entries.
   - Tapping a command with no `inputHint` (e.g. `/compact`) executes it immediately via `POST /command`; tapping a command with arguments (e.g. `/plan [off|message]`) or any Skill (e.g. `/dsh-doc`) fills `/name ` into `editPrompt` and places the cursor at the end.

4. **Enhanced Approval Card & Command Timeline Items (`DshSessionActivity.kt` & `DshTimelineAdapter.kt`)**:
   - Approval card resolves `displayReason` for the active locale (`zh` / `en`), falls back to `reason`, and renders `approval.arguments` (pretty-printed or raw command/JSON) inside a selectable surface box so the user sees exact tool parameters before approving.
   - `DshTimelineAdapter` renders `kind == "command"` cards with `/name args` header and success/error result text.

---

## 4. Testing Strategy

- **`dsh-plugin` (`dsh-plugin/test/server.test.mjs`)**:
  - Prepend waterfall test proving `aidevmob` intercepts `approval/request` and `user-questions/request` even when a downstream Desktop listener never calls `next()`, and correlates `tool/call` arguments onto `pendingApprovals`.
  - Capabilities endpoint test (`commands` + Chinese aliases + `skills` + `permissionCatalog` + `planMode`).
  - Slash command execution test (`/compact`, Chinese alias `/计划`, and auto-routing `/compact` sent to `/prompt`), plus `command/run` + `command/done` timeline folding.
  - Mode switching test (`POST /mode` for `permissionPreset` + `approval.setPolicy` narration and `planMode` toggle).
- **Android (`app/src/test/java/com/devhc/aidevmob/dsh/DshIntegrationTest.kt`)**:
  - `DshJsonCodec` parsing for capabilities, `permissionPreset`, `planMode`, `command` timeline items, and `pendingApprovals` with `arguments` + `displayReason`.
  - `DshSlashMatcher` filtering by English name, Chinese alias, and completion behavior.
  - `DshApiClient` HTTP tests for `/capabilities`, `/command`, and `/mode`.
- **Go Gateway (`server/`)**:
  - Existing reverse proxy routes `/api/v1/dsh/*` transparently; run `go test -race ./...` and `go vet ./...`.

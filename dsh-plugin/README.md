# `@aidevmob/dsh-plugin`

DeepSeek Harness (`dsh`) plugin that links `~/work/deepseek-harness` with `ai-mob-dev`:

1. **Mobile REST & SSE API (`127.0.0.1:12545`, `/api/v1/dsh/*`)**:
   - `GET /api/v1/dsh/healthz` — health status
   - `GET /api/v1/dsh/projects` — list all workspaces (projects) and their sessions with running status, latest message preview, and pending approval/question counts
   - `POST /api/v1/dsh/sessions` — create a new session in a project (`workspaceId` or `cwd`) with an optional initial prompt
   - `GET /api/v1/dsh/sessions/:sessionId` — read session conversation progress (user prompts, assistant thinking & markdown replies, tool calls/results, inbox queue, pending approvals, pending questions)
   - `POST /api/v1/dsh/sessions/:sessionId/prompt` — send a prompt (`mode: "queue" | "steer"`, auto-dispatching registered slash commands and built-in Chinese aliases)
   - `GET /api/v1/dsh/sessions/:sessionId/capabilities` — list session-effective slash commands, skills, permission presets catalog, and plan mode state
   - `POST /api/v1/dsh/sessions/:sessionId/command` — execute a registered slash command (`/compact`, `/plan`, `/permission`, etc.) directly
   - `POST /api/v1/dsh/sessions/:sessionId/mode` — switch session permission preset (`workspace-write`, `danger-full-access`, `auto`, etc.) and/or toggle `planMode`
   - `POST /api/v1/dsh/sessions/:sessionId/cancel` — cancel the active turn
   - `POST /api/v1/dsh/sessions/:sessionId/approval` — approve (`allowed-once`) or reject (`rejected`) a pending tool approval request from the phone (prepended ahead of Desktop waterfall so both phone and desktop receive requests concurrently)
   - `POST /api/v1/dsh/sessions/:sessionId/question` — submit validated batch answers (`{ callId, answers: [{ id, selected, custom? }] }`) for active or continued `ask_user_question` prompts, including single/multi-select, free-text, and scoped approval-intent actions
   - `GET /api/v1/dsh/events` — Server-Sent Events stream for real-time updates
2. **`aidevmob-server` MCP Integration**:
   - Automatically registers `http://127.0.0.1:12542/mcp` into `ctx.mcpManager` under the `aidevmob` server name when available.

## Link to `deepseek-harness`

### Windows

Double-click `dsh-plugin\install.bat`, or run it from a terminal:

```bat
dsh-plugin\install.bat
```

The installer detects Windows DeepSeek Harness from `DSH_INSTALL_DIR`, the Desktop installation under `%LOCALAPPDATA%\Programs\DeepSeek Harness` or Program Files, `dsh` on `PATH`, or a source checkout. It registers the plugin in `%DSH_HOME%\cordis.patch.yml` (default `%USERPROFILE%\.dsh`) and links the plugin into the HMR roots of existing profiles. An existing `aidevmob` entry is left unchanged.

Use `--dry-run` to preview the detection and changes, `--no-pause` when running unattended, and `--skip-gateway` to skip the unified gateway setup. By default the installer then calls the root `install.bat --gateway-only --no-pause`, which configures and starts `agent-gateway` on `127.0.0.1:12543`. `DSH_HOME`, `DSH_INSTALL_DIR`, and `DSH_REPO` override the detected paths.

### macOS / Linux

Run from the root of `ai-mob-dev`:

```bash
./scripts/link_dsh.sh
```

This registers the plugin in `~/.dsh/cordis.patch.yml` (the global home patch layer loaded by all `deepseek-harness` profiles, including `dsh web`, `desktop`, and `dsh-tui`). Unless `--skip-gateway` is given, it then runs the root `install.sh --gateway-only --no-pause` to configure and start the unified `agent-gateway` on `127.0.0.1:12543`.

You can also pass it explicitly on launch:

```bash
cd ~/work/deepseek-harness
pnpm dsh web --patch ~/work/ai-mob-dev/dsh-plugin/cordis.patch.yml
```

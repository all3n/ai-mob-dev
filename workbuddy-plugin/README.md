# @aidevmob/workbuddy-bridge

Mobile bridge for **WorkBuddy Code CLI**. It exposes the same agent session DTOs as `@aidevmob/dsh-plugin`, so the AiDevMob Android client can browse sessions, follow progress, send prompts and resolve tool approvals without a second UI protocol.

## Why a bridge is needed

WorkBuddy does not expose a stable third-party API for arbitrary desktop sessions. `codebuddy --serve` does expose a local REST API and an ACP endpoint, but their envelopes and event model differ from the DSH API used by the Android app. This package performs that translation:

```
Android --/api/v1/dsh/*--> aidevmob-server (12541) --same path--> agent-gateway (12543)
                                                                  |  workbuddy backend
                                                                  v
                                                         workbuddy-bridge (12544)
                                                                  |  REST /api/v1/*
                                                                  |  ACP  /api/v1/acp
                                                                  v
                                                            codebuddy --serve (8321)
```

The bridge also accepts `/api/v1/workbuddy/*` when called directly, but in the standard deployment only the canonical `/api/v1/dsh/*` path is used.

## Start

1. Start the Code CLI HTTP service on the host that runs WorkBuddy:

   ```bash
   codebuddy --serve --port 8321
   ```

   Keep the generated gateway password; it is passed to the bridge as `CODEBUDDY_GATEWAY_TOKEN`.

   To list the conversations already stored by the WorkBuddy desktop app (instead of a separate
   CLI-only profile), point the CLI at the WorkBuddy config directory (`~/.workbuddy` on
   macOS/Linux, `%USERPROFILE%\.workbuddy` on Windows):

   ```bash
   # Windows (cmd / PowerShell)
   set CODEBUDDY_CONFIG_DIR=%USERPROFILE%\.workbuddy
   codebuddy --serve --port 8321

   # macOS / Linux
   CODEBUDDY_CONFIG_DIR="$HOME/.workbuddy" codebuddy --serve --port 8321
   ```

   Without it `codebuddy --serve` reads `~/.codebuddy`, so a fresh CLI profile returns no sessions
   even though the desktop app has existing projects.

2. Start the bridge:

   ```bash
   cd workbuddy-plugin
   CODEBUDDY_CLI_URL=http://127.0.0.1:8321 \
   CODEBUDDY_GATEWAY_TOKEN=<gateway-password> \
   AIDEVMOB_WB_ADDR=127.0.0.1:12544 \
   AIDEVMOB_API_TOKEN=<mobile-token> \
   npm start
   ```

   `AIDEVMOB_API_TOKEN` is optional. When set, the Android client must send the same value as its bearer token.

3. Start `agent-gateway` (its default `AGENT_BACKEND=auto` picks WorkBuddy whenever it is online; or set `AGENT_BACKEND=workbuddy`) and point `aidevmob-server` at it via `--agent-addr 127.0.0.1:12543` (see `../agent-gateway/README.md`). The AiDevMob Agent tab connects to the single gateway port and switches between Auto / DSH / WorkBuddy / Doubao with the chips at the top of the page — no endpoint change is needed. Root `install.bat` / `install.sh` detects the WorkBuddy CLI and configures the gateway automatically. Without the gateway, the app can also point directly at `127.0.0.1:12544`, which still accepts `/api/v1/dsh/*`.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEBUDDY_CLI_URL` | `http://127.0.0.1:8321` | Base URL of `codebuddy --serve` |
| `CODEBUDDY_GATEWAY_TOKEN` | empty | Gateway password / bearer token for the CLI API |
| `AIDEVMOB_WB_ADDR` | `127.0.0.1:12544` | Listen address of this bridge |
| `AIDEVMOB_API_TOKEN` | empty | Bearer token required by mobile clients |

## API

Both `/api/v1/workbuddy/*` and `/api/v1/dsh/*` are accepted. Routes and response shapes match the DSH bridge:

- `GET /healthz`
- `GET /projects`
- `POST /sessions`
- `GET /sessions/:id`
- `GET /sessions/:id/capabilities`
- `POST /sessions/:id/prompt`
- `POST /sessions/:id/cancel`
- `POST /sessions/:id/approval`
- `POST /sessions/:id/question`
- `POST /sessions/:id/command`
- `POST /sessions/:id/mode`
- `GET /events` (SSE)

## Mapping notes and limitations

- Session discovery uses `GET /api/v1/sessions?cwd=*`; timeline and pending requests come from `GET /api/v1/sessions/:id/replay`, which does not take an ACP writer.
- Prompts, cancellation, mode changes and approval answers use ACP. If a session already has a writer (for example an open CLI/TUI), prompt falls back to `POST /api/v1/sessions/:id/reply`, which only works for the CLI's current live session.
- `steer` sends `session/cancel` before `session/prompt`; WorkBuddy does not have a distinct steer primitive.
- WorkBuddy Code CLI is Beta. Endpoint names and ACP extension methods may change between CLI versions; the bridge is pinned to the shapes documented by CLI 5.13.x.
- Pending interruptions are reconstructed from replay on each poll. After restarting the bridge, stale requests that the CLI no longer accepts may still appear once; refresh after deciding them.

## Test

```bash
npm test
```

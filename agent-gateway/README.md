# @aidevmob/agent-gateway

Single-process API gateway for the AiDevMob Android client. It exposes one canonical mobile API — `/api/v1/dsh/*` — on a single port (`127.0.0.1:12543`) and forwards it to one of three backends:

- `dsh` — `@aidevmob/dsh-plugin` running inside DeepSeek Harness (default `http://127.0.0.1:12545`)
- `workbuddy` — `@aidevmob/workbuddy-bridge` (default `http://127.0.0.1:12544`)
- `doubao` — `@aidevmob/doubao-bridge` (default `http://127.0.0.1:12546`)
- `auto` (default) — probes each upstream's `/healthz` and picks the first available backend in `AGENT_AUTO_PRIORITY` order (`dsh,workbuddy,doubao`)

Aliases `/api/v1/workbuddy/*`, `/api/v1/doubao/*` and `/api/v1/agent/*` are accepted and rewritten to `/api/v1/dsh/*`, so the phone always speaks one protocol regardless of the selected backend.

## Run

```bash
npm start
```

Defaults to `127.0.0.1:12543`. Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `AIDEVMOB_AGENT_ADDR` | `127.0.0.1:12543` | Gateway listen address |
| `AGENT_BACKEND` | `auto` | `auto`, `dsh`, `workbuddy` or `doubao` |
| `AGENT_AUTO_PRIORITY` | `dsh,workbuddy,doubao` | Probe order used when `AGENT_BACKEND=auto` |
| `AGENT_HEALTH_CACHE_MS` | `1000` | How long upstream health results are cached |
| `AGENT_PROBE_TIMEOUT_MS` | `800` | Per-upstream `/healthz` probe timeout |
| `DSH_UPSTREAM` | `http://127.0.0.1:12545` | DSH plugin HTTP address |
| `WORKBUDDY_UPSTREAM` | `http://127.0.0.1:12544` | WorkBuddy bridge HTTP address |
| `DOUBAO_UPSTREAM` | `http://127.0.0.1:12546` | Doubao bridge HTTP address |
| `AGENT_API_TOKEN` / `AIDEVMOB_API_TOKEN` | empty | Bearer token clients must present |
| `AGENT_UPSTREAM_TOKEN` / `AIDEVMOB_UPSTREAM_TOKEN` | empty | Bearer token injected into upstream requests |
| `AGENT_ALLOW_BACKEND_OVERRIDE` | `true` | Allow per-request `X-Agent-Backend: auto\|dsh\|workbuddy\|doubao` |
| `AIDEVMOB_AGENT_PID_FILE` | empty | Optional path where the running gateway writes its PID |

Example for WorkBuddy:

```bash
AGENT_BACKEND=workbuddy \
WORKBUDDY_UPSTREAM=http://127.0.0.1:12544 \
AGENT_API_TOKEN=mob-secret \
AGENT_UPSTREAM_TOKEN=bridge-secret \
npm start
```

Example for Doubao (the bridge needs a logged-in `doubao` CLI, see `../doubao-plugin/README.md`):

```bash
AGENT_BACKEND=doubao \
DOUBAO_UPSTREAM=http://127.0.0.1:12546 \
AGENT_API_TOKEN=mob-secret \
AGENT_UPSTREAM_TOKEN=bridge-secret \
npm start
```

`GET /healthz` (no auth) returns `status`, `service`, `version`, `backend`, `resolvedBackend`, `autoPriority`, `backendOverride` and `backends`, where each backend entry has `{url, available, service, version}`. `GET /api/v1/dsh/gateway/backends` (aliases work too, auth as usual) returns the same backend directory for clients. When `auto` is active and no upstream answers, data requests fail with `502` and an error naming the tried backends.

### Gateway control script and one-click install

`../scripts/agent-gateway-ctl.mjs` configures and runs the gateway as a background service:

```bash
node scripts/agent-gateway-ctl.mjs configure --backend auto --addr 127.0.0.1:12543
node scripts/agent-gateway-ctl.mjs start
node scripts/agent-gateway-ctl.mjs status
node scripts/agent-gateway-ctl.mjs stop
node scripts/agent-gateway-ctl.mjs install-autostart   # logon (Windows) / LaunchAgent (macOS) / systemd user unit (Linux)
```

Configuration is stored in `~/.aidevmob/agent-gateway.env` (mode 0600), the log in `~/.aidevmob/logs/agent-gateway.log` and the PID in `~/.aidevmob/agent-gateway.pid`. Override the base directory with `AIDEVMOB_HOME`.

From the repository root, `install.bat` (Windows) and `install.sh` (macOS/Linux) wrap plugin registration, CLI detection and gateway setup in one command; see the root README for flags.

## Behind `aidevmob-server`

Point the Go server at the gateway instead of at individual plugins:

```bash
go run ./cmd/aidevmob-server --agent-addr 127.0.0.1:12543
```

The Android app defaults to this single gateway port (`127.0.0.1:12543`, or the gateway over an FRPC tunnel). Backend selection lives in the app's Agent tab chip row (**Auto / DSH / WorkBuddy / Doubao**) and is sent on every request as `X-Agent-Backend`; online/offline dots come from `GET /api/v1/dsh/gateway/backends`. `aidevmob-server` (`127.0.0.1:12541/api/v1/dsh/*`) still works as a first hop in front of the gateway.

## Tests

```bash
npm test
```

Covers canonical/alias routing (DSH, WorkBuddy, Doubao), `auto` selection and health reporting, per-request override and validation, client/upstream tokens, SSE streaming, config defaults, and upstream failure handling.

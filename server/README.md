# AiDevMob server

`server/` is a standalone Go module that lets local development projects report
state to AiDevMob and lets the phone read that state through an existing FRPC
tunnel.

## Start

```bash
cd server
go run ./cmd/aidevmob-server \
  --api-addr 127.0.0.1:12541 \
  --mcp-addr 127.0.0.1:12542 \
  --agent-addr 127.0.0.1:12545
```

The API and preview proxy listen on `127.0.0.1:12541`. The local MCP HTTP
endpoint listens on `127.0.0.1:12542`. Requests to `/api/v1/dsh/*` (and the
`/api/v1/workbuddy/*` / `/api/v1/doubao/*` / `/api/v1/agent/*` aliases) on the API listener are
proxied to the single `--agent-addr` upstream (`127.0.0.1:12545` by default,
served by `../agent-gateway`). `--dsh-addr` is still accepted as a deprecated
alias for `--agent-addr`. Configure FRPC yourself so the phone's visitor port
reaches the API address; this module does not start or configure `frps`/`frpc`.

For a service that needs to be reachable by an FRPC process on another host,
bind the API explicitly, for example `--api-addr 0.0.0.0:12541`, and set
`--api-token` instead of exposing an unauthenticated API.

## MCP endpoint

The MCP endpoint is:

```text
http://127.0.0.1:12542/mcp
```

It exposes these tools:

- `register_app` — create or update an app identity.
- `report_log` — send a log line with level and structured fields.
- `report_artifact` — report an APK, report, generated file, or other artifact.
- `report_event` — send an arbitrary structured development event.
- `register_preview` — register a local HTTP port for mobile preview.
- `unregister_preview` — remove a preview registration.
- `get_snapshot` — read apps, previews, logs, artifacts, and recent events.

Example MCP tool call for a local web server on port `31234`:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "register_preview",
    "arguments": {
      "app_name": "test_app",
      "port": 31234,
      "protocol": "http",
      "title": "test web preview"
    }
  }
}
```

Only ports explicitly registered through MCP are proxied. The upstream target
is always `127.0.0.1:<port>`; arbitrary hosts cannot be supplied through the
preview API.

## API

Useful read-only endpoints:

```text
GET /healthz
GET /api/v1/apps
GET /api/v1/apps/{app_name}
GET /api/v1/apps/{app_name}/logs
GET /api/v1/apps/{app_name}/artifacts
GET /api/v1/apps/{app_name}/previews
GET /api/v1/events?app_name=test_app&after=<event-id>
GET /api/v1/snapshot
```

After registering `test_app` port `31234`, the preview URL is:

```text
http://127.0.0.1:12541/test_app/31234/
```

The path prefix is removed before forwarding, so the upstream receives `/` or
the requested subpath. Query strings, normal HTTP methods, and WebSocket
upgrade requests are handled by Go's reverse proxy.

Use an optional bearer token when the API is reachable beyond the local host:

```bash
go run ./cmd/aidevmob-server \
  --api-addr 127.0.0.1:12541 \
  --mcp-addr 127.0.0.1:12542 \
  --api-token "$AIDEVMOB_API_TOKEN" \
  --mcp-token "$AIDEVMOB_MCP_TOKEN"
```

State is intentionally in memory for this first module version. Restarting the
process clears app state, logs, artifacts, and preview registrations; the
project can add a durable store later without changing the MCP/API contracts.

## Validate

```bash
cd server
go test ./...
go vet ./...
```

GitHub Actions runs the same checks in `.github/workflows/server.yml` for
changes under `server/`: formatting, race-enabled tests, `go vet`, and a server
binary build.

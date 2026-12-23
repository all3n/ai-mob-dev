#!/usr/bin/env bash
# AiDevMob unified one-click installer for macOS / Linux.
# Registers the DSH plugin when present, configures the single-port agent gateway
# (dsh / workbuddy / doubao), registers login autostart, and starts it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${SCRIPT_DIR}"
CTL="${ROOT}/scripts/agent-gateway-ctl.mjs"

NO_PAUSE=1
DRY_RUN=0
SKIP_DSH=0
GATEWAY_ONLY=0
NO_AUTOSTART=0
NO_START=0
INSTALL_DOUBAO_CLI=0
BACKEND="auto"

usage() {
  cat <<'EOF'
AiDevMob unified agent installer for macOS / Linux

Usage: ./install.sh [options]

  --backend <auto|dsh|workbuddy|doubao>  Default backend (default: auto)
  --gateway-only       Only configure/start the gateway; skip DSH plugin registration
  --skip-dsh           Skip DeepSeek Harness plugin registration
  --no-autostart       Do not register gateway startup at login
  --no-start           Configure only; do not start the gateway
  --install-doubao-cli Install @bytedance/doubao-cli globally when missing
  --dry-run            Preview actions without changing files or services
  --no-pause           Accepted for parity with install.bat (no-op)
  -h, --help           Show this help

This installer registers the DSH plugin when available, detects WorkBuddy and
Doubao CLI, writes ~/.aidevmob/agent-gateway.env, registers login autostart,
and starts the single-port gateway on 127.0.0.1:12543.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-pause)
      NO_PAUSE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-dsh)
      SKIP_DSH=1
      shift
      ;;
    --gateway-only)
      GATEWAY_ONLY=1
      SKIP_DSH=1
      shift
      ;;
    --no-autostart)
      NO_AUTOSTART=1
      shift
      ;;
    --no-start)
      NO_START=1
      shift
      ;;
    --install-doubao-cli)
      INSTALL_DOUBAO_CLI=1
      shift
      ;;
    --backend)
      if [[ $# -lt 2 ]]; then
        echo "[ERROR] --backend requires a value: auto, dsh, workbuddy, or doubao." >&2
        exit 2
      fi
      BACKEND="$2"
      shift 2
      ;;
    --backend=*)
      BACKEND="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "${BACKEND}" in
  auto|dsh|workbuddy|doubao) ;;
  *)
    echo "[ERROR] Invalid backend '${BACKEND}'. Use auto, dsh, workbuddy, or doubao." >&2
    exit 2
    ;;
esac

if [[ ! -f "${CTL}" ]]; then
  echo "[ERROR] Gateway control script not found: ${CTL}" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 18+ is required but 'node' was not found on PATH." >&2
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "${NODE_MAJOR}" -lt 18 ]]; then
  echo "[ERROR] Node.js 18+ is required (found v${NODE_MAJOR})." >&2
  exit 1
fi

echo "============================================================"
echo "AiDevMob unified agent installer"
echo "============================================================"
echo "Repository: ${ROOT}"
node --version
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] No files, services or autostart entries will be changed."
fi

if [[ "${SKIP_DSH}" -eq 0 ]]; then
  echo
  echo "[1/4] DeepSeek Harness plugin"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] Would run scripts/link_dsh.sh --skip-gateway"
  elif [[ -f "${ROOT}/scripts/link_dsh.sh" ]]; then
    if ! bash "${ROOT}/scripts/link_dsh.sh" --skip-gateway; then
      echo "[WARN] DeepSeek Harness plugin registration failed. Continuing with gateway setup."
    fi
  else
    echo "[WARN] scripts/link_dsh.sh not found; skipping DeepSeek Harness."
  fi
fi

echo
echo "[2/4] Detecting agent backends"
if command -v codebuddy >/dev/null 2>&1; then
  echo "[OK] WorkBuddy: codebuddy on PATH"
  echo "     Start it with: codebuddy --serve --port 8321"
  echo "     (set CODEBUDDY_CONFIG_DIR=\"\$HOME/.workbuddy\" to read WorkBuddy desktop sessions)"
  echo "     Then set CODEBUDDY_GATEWAY_TOKEN and run workbuddy-plugin (see workbuddy-plugin/README.md)."
else
  echo "[INFO] WorkBuddy Code CLI not found on PATH. Install WorkBuddy or add codebuddy to PATH."
fi

if command -v doubao >/dev/null 2>&1; then
  echo "[OK] Doubao CLI: $(command -v doubao)"
  echo "     Verify login with: doubao auth status --verify"
else
  if [[ "${INSTALL_DOUBAO_CLI}" -eq 1 && "${DRY_RUN}" -eq 0 ]]; then
    echo "Installing @bytedance/doubao-cli globally..."
    if npm install -g @bytedance/doubao-cli --no-audit --no-fund && command -v doubao >/dev/null 2>&1; then
      echo "[OK] Doubao CLI: $(command -v doubao)"
    else
      echo "[WARN] Doubao CLI installation failed; install it manually."
    fi
  else
    echo "[INFO] Doubao CLI not found. Install it with: npm install -g @bytedance/doubao-cli && doubao login"
  fi
fi

echo
echo "[3/4] Unified agent gateway (port 12543)"
if [[ "${DRY_RUN}" -eq 1 ]]; then
  node "${CTL}" configure --backend "${BACKEND}" --dry-run
  if [[ "${NO_AUTOSTART}" -eq 0 ]]; then
    node "${CTL}" install-autostart --backend "${BACKEND}" --dry-run
  fi
  if [[ "${NO_START}" -eq 0 ]]; then
    echo "[DRY-RUN] Would start the gateway on 127.0.0.1:12543 and print its status."
  fi
else
  node "${CTL}" configure --backend "${BACKEND}"
  if [[ "${NO_AUTOSTART}" -eq 0 ]]; then
    if ! node "${CTL}" install-autostart; then
      echo "[WARN] Could not register login autostart. Gateway can still be started manually."
    fi
  fi
  if [[ "${NO_START}" -eq 0 ]]; then
    node "${CTL}" start
    node "${CTL}" status
  fi
fi

echo
echo "[4/4] Done"
echo "  Gateway endpoint : http://127.0.0.1:12543"
echo "  Android endpoint : 127.0.0.1:12543 (unified gateway, default; 12541 aidevmob-server also works)"
echo "  Backend selection: Agent tab chips (Auto / DSH / WorkBuddy / Doubao)"
echo "  Manage gateway   : node scripts/agent-gateway-ctl.mjs status | stop | restart"
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] Finished. No changes were made."
fi

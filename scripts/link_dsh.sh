#!/usr/bin/env bash
set -euo pipefail

SKIP_GATEWAY=0
for arg in "$@"; do
  case "${arg}" in
    --skip-gateway)
      SKIP_GATEWAY=1
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./scripts/link_dsh.sh [--skip-gateway]

Links @aidevmob/dsh-plugin into ~/.dsh/cordis.patch.yml and profile HMR roots.
By default it then runs the repository root install.sh --gateway-only to set
up the single-port agent gateway (dsh / workbuddy / doubao).
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" >&2
      exit 2
      ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${REPO_ROOT}/dsh-plugin"
PLUGIN_ENTRY="${PLUGIN_DIR}/src/index.js"
DSH_HOME_DIR="${DSH_HOME:-${HOME}/.dsh}"
DSH_REPO="${DSH_REPO:-${HOME}/work/deepseek-harness}"

mkdir -p "${DSH_HOME_DIR}"

# Symlink @aidevmob/dsh-plugin into each initialized profile's node_modules FIRST so dsh-hmr's
# profileRoots() tracks and evicts changed files in dsh-plugin/src/*.js on patch reload.
if [[ -d "${DSH_HOME_DIR}/profiles" ]]; then
  for profile_dir in "${DSH_HOME_DIR}/profiles"/*; do
    [[ -d "${profile_dir}" ]] || continue
    scope_dir="${profile_dir}/node_modules/@aidevmob"
    mkdir -p "${scope_dir}"
    ln -sfn "${PLUGIN_DIR}" "${scope_dir}/dsh-plugin"
    echo "Linked HMR root: ${scope_dir}/dsh-plugin -> ${PLUGIN_DIR}"
  done
fi

PATCH_FILE="${DSH_HOME_DIR}/cordis.patch.yml"
STAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ ! -f "${PATCH_FILE}" ]]; then
  cat > "${PATCH_FILE}" <<EOF
# Global DSH home patch layer managed by ai-mob-dev (refreshed ${STAMP})
- insert:
    - id: aidevmob
      name: '${PLUGIN_ENTRY}'
EOF
  echo "Created ${PATCH_FILE} with aidevmob plugin (${PLUGIN_ENTRY})"
else
  if grep -q "id: aidevmob" "${PATCH_FILE}"; then
    # Update refresh comment in-place (or prepend one) so Chokidar awaitWriteFinish triggers live HMR reload.
    python3 - "${PATCH_FILE}" "${STAMP}" <<'PY'
import re, sys
path, stamp = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    content = f.read()
header = f"# Global DSH home patch layer managed by ai-mob-dev (refreshed {stamp})"
if re.search(r"^# Global DSH home patch layer managed by ai-mob-dev.*$", content, flags=re.M):
    updated = re.sub(r"^# Global DSH home patch layer managed by ai-mob-dev.*$", header, content, count=1, flags=re.M)
else:
    updated = header + "\n" + content
with open(path, "w", encoding="utf-8") as f:
    f.write(updated)
PY
    echo "Refreshed aidevmob plugin in ${PATCH_FILE} (${STAMP})"
  else
    cat >> "${PATCH_FILE}" <<EOF

# Global DSH home patch layer managed by ai-mob-dev (refreshed ${STAMP})
- insert:
    - id: aidevmob
      name: '${PLUGIN_ENTRY}'
EOF
    echo "Appended aidevmob plugin (${PLUGIN_ENTRY}) to ${PATCH_FILE}"
  fi
fi

echo "Linked @aidevmob/dsh-plugin -> ${PATCH_FILE}"
if [[ -d "${DSH_REPO}" ]]; then
  echo "Detected deepseek-harness at ${DSH_REPO}"
fi

if [[ "${SKIP_GATEWAY}" -eq 0 && -f "${REPO_ROOT}/install.sh" ]]; then
  echo
  echo "Installing unified agent gateway on port 12545 (one-click)..."
  if bash "${REPO_ROOT}/install.sh" --gateway-only --no-pause; then
    echo "Gateway health check: http://127.0.0.1:12545/healthz"
  else
    echo "[WARN] Unified agent gateway setup did not complete." >&2
    echo "       Run ./install.sh --gateway-only to retry." >&2
  fi
fi

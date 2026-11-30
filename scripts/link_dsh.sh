#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${REPO_ROOT}/dsh-plugin"
PLUGIN_ENTRY="${PLUGIN_DIR}/src/index.js"
DSH_HOME_DIR="${DSH_HOME:-${HOME}/.dsh}"
DSH_REPO="${DSH_REPO:-${HOME}/work/deepseek-harness}"

mkdir -p "${DSH_HOME_DIR}"

PATCH_FILE="${DSH_HOME_DIR}/cordis.patch.yml"

if [[ ! -f "${PATCH_FILE}" ]]; then
  cat > "${PATCH_FILE}" <<EOF
# Global DSH home patch layer managed by ai-mob-dev
- insert:
    - id: aidevmob
      name: '${PLUGIN_ENTRY}'
EOF
  echo "Created ${PATCH_FILE} with aidevmob plugin (${PLUGIN_ENTRY})"
else
  if grep -q "id: aidevmob" "${PATCH_FILE}"; then
    echo "aidevmob plugin is already configured in ${PATCH_FILE}"
  else
    cat >> "${PATCH_FILE}" <<EOF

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

#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"${SCRIPT_DIR}/start-bridge.sh"
EXIT_CODE=$?

echo ""
echo "gemini-bridge stopped (exit code: ${EXIT_CODE})."
read -r -p "Press Enter to close this window..." _ || true
exit "${EXIT_CODE}"

#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVER_DIR="${ROOT_DIR}/server"
APP_DATA_DIR="${HOME}/.gemini-bridge"
VENV_DIR="${APP_DATA_DIR}/venv"
ENV_FILE="${ROOT_DIR}/.env"
ENV_EXAMPLE="${ROOT_DIR}/.env.example"

echo "============================================================"
echo "  gemini-bridge — Local Proxy Launcher"
echo "============================================================"
echo "Project directory: ${ROOT_DIR}"

PYTHON_BIN=""
for cand in python3 python; do
  if command -v "$cand" >/dev/null 2>&1; then
    if "$cand" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >/dev/null 2>&1; then
      PYTHON_BIN="$(command -v "$cand")"
      break
    fi
  fi
done

if [ -z "$PYTHON_BIN" ]; then
  echo "[ERROR] Python 3.9 or newer was not found on your system."
  echo "Please install Python 3 from https://www.python.org/downloads/ and run this launcher again."
  exit 1
fi

echo "Using Python: ${PYTHON_BIN} ($("${PYTHON_BIN}" --version))"

mkdir -p "${APP_DATA_DIR}"

if [ ! -x "${VENV_DIR}/bin/python" ]; then
  echo "[SETUP] Creating isolated virtual environment at ${VENV_DIR}..."
  if ! "${PYTHON_BIN}" -m venv "${VENV_DIR}"; then
    echo "[ERROR] Failed to create virtual environment at ${VENV_DIR}."
    exit 1
  fi
fi

VENV_PY="${VENV_DIR}/bin/python"

if [ ! -f "${VENV_DIR}/.deps-installed" ] || [ "${SERVER_DIR}/requirements.txt" -nt "${VENV_DIR}/.deps-installed" ]; then
  echo "[SETUP] Installing server dependencies (this only runs on first setup or updates)..."
  "${VENV_PY}" -m pip install --upgrade pip --disable-pip-version-check || {
    echo "[ERROR] Failed to upgrade pip."
    exit 1
  }
  "${VENV_PY}" -m pip install -r "${SERVER_DIR}/requirements.txt" --disable-pip-version-check || {
    echo "[ERROR] Failed to install dependencies from server/requirements.txt."
    exit 1
  }
  touch "${VENV_DIR}/.deps-installed"
fi

if [ ! -f "${ENV_FILE}" ] && [ -f "${ENV_EXAMPLE}" ]; then
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"
  echo "[SETUP] Created .env from .env.example"
fi

echo ""
echo "Starting local proxy at http://127.0.0.1:8765/v1"
echo "Keep this window open while using Cline in VS Code. Press Ctrl+C to stop."
echo ""

cd "${SERVER_DIR}" || exit 1
exec "${VENV_PY}" -m uvicorn proxy:app --host 127.0.0.1 --port 8765

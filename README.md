# gemini-bridge

<p align="center">
  <img src="extension/icons/icon-128.png" alt="gemini-bridge logo" width="96" height="96" />
</p>

<p align="center">
  <strong>Local bridge between Cline (VS Code) and Gemini Web</strong><br />
  Exposes an OpenAI-compatible API (<code>http://127.0.0.1:8765/v1</code>) backed by an active <strong>Gemini Web</strong> (<code>gemini.google.com</code>) tab in <strong>Firefox</strong> or <strong>Chromium-based browsers</strong> (Chrome, Edge, Brave, Arc, Opera, Vivaldi) with zero paid API key required.
</p>

## Architecture

```
Cline (VS Code) ──(HTTP / SSE)──▶ Local Proxy (FastAPI :8765) ──(WebSocket)──▶ Browser Extension (MV3) ──▶ gemini.google.com
```

- **Proxy Server (`server/proxy.py`, `v0.4.0`):** FastAPI server providing `/health`, `/v1/models`, `/v1/chat/completions` (streaming SSE & non-streaming, with OpenAI tool-call parsing and `json.JSONDecoder.raw_decode`), and `/ws` with loopback CORS, optional `GEMINI_BRIDGE_TOKEN` auth, and `.env` loading.
- **Browser Extension (`extension/`, `v0.4.0`):** Manifest V3 extension supporting both **Firefox** (`background.scripts` + Gecko ID + keepalive port/alarms) and **Chromium** (`background.service_worker`), complete with a popup (`popup.html`, `popup.css`, `popup.js`) for health checks, multi-account (`/u/N/`) tab selection, and connection settings.
- **Packager (`scripts/build_extensions.py`):** Generates `16x16`, `48x48`, and `128x128` icons, validates manifests and assets against `server/proxy.py` version, and builds `dist/gemini-bridge-firefox.zip` and `dist/gemini-bridge-chromium.zip`.

## Quick Start

### 1. Start the Local Proxy

```bash
python3 -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt
cp .env.example .env      # optional
python3 server/proxy.py
```

Verify health at `http://127.0.0.1:8765/health` or models at `http://127.0.0.1:8765/v1/models`.

### 2. Build & Load the Extension

```bash
python3 scripts/build_extensions.py
```

- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `extension/manifest.json` (or load from `dist/gemini-bridge-firefox.zip`).
- **Chrome / Edge / Brave / Arc / Opera / Vivaldi:** Extract `dist/gemini-bridge-chromium.zip`, open `chrome://extensions` (or equivalent), enable **Developer mode**, and click **Load unpacked**.

### 3. Connect Cline in VS Code

1. Open a `https://gemini.google.com` tab and sign in.
2. In Cline settings, set **API Provider** to **OpenAI Compatible**, **Base URL** to `http://127.0.0.1:8765/v1`, **Model** to `gemini-web`, and **API Key** to your `GEMINI_BRIDGE_TOKEN` (or any placeholder if auth is disabled).

## Configuration

See `.env.example` for all supported environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `GEMINI_BRIDGE_HOST` | `127.0.0.1` | Bind host (keep `127.0.0.1` for local-only access) |
| `GEMINI_BRIDGE_PORT` | `8765` | HTTP & WebSocket port |
| `GEMINI_BRIDGE_TOKEN` | *(empty)* | Optional bearer / query token for HTTP and `/ws` |
| `GEMINI_BRIDGE_ALLOWED_ORIGINS` | *(empty)* | Comma-separated extra allowed origins |
| `GEMINI_BRIDGE_DEBUG` | `0` | Enable verbose diagnostics (`1`/`true`) |

## Documentation & Contributing

- [Security Policy](docs/SECURITY.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
- [License](LICENSE)

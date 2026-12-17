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

Choose the flow that matches how you want to use `gemini-bridge`: **End User (All-in-One Release Bundle & One-Click Launchers, no terminal workflow)** or **Developer (Console, source build & smoke tests)**.

### Option A: End User (Release Bundle & One-Click Launchers)

Requires **Python 3.9+** installed on your system (on Windows, check **Add python.exe to PATH** during installation).

1. **Download and extract the all-in-one bundle:** From GitHub **Releases**, download `gemini-bridge-bundle.zip` (contains `server/`, `scripts/start-bridge.*`, `dist/gemini-bridge-firefox.zip`, `dist/gemini-bridge-chromium.zip`, `README.md`, `.env.example`, `docs/`, and `LICENSE`) and unzip it into a folder on your computer.
   *(Individual browser extension zips are also attached separately in Releases if you only need to update the extension.)*
2. **Start the local proxy with your OS launcher:**
   - **macOS:** Double-click `scripts/start-bridge.command`. (If Gatekeeper blocks an unsigned script, right-click it and select **Open**.)
   - **Windows:** Double-click `scripts/start-bridge.bat`.
   - **Linux:** Run `scripts/start-bridge.sh` from your file manager or desktop launcher.
   *(On first run, the launcher creates an isolated virtual environment under `~/.gemini-bridge/venv` or `%LOCALAPPDATA%\gemini-bridge\venv` and installs dependencies automatically. Launchers bind to the default `127.0.0.1:8765`.)*
3. **Load the extension in your browser:**
   - **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `dist/gemini-bridge-firefox.zip`.
   - **Chrome / Edge / Brave / Arc / Opera / Vivaldi:** Extract `dist/gemini-bridge-chromium.zip`, open `chrome://extensions` (or equivalent), enable **Developer mode**, and click **Load unpacked** on the extracted folder.

Verify the proxy is running at `http://127.0.0.1:8765/health` or `http://127.0.0.1:8765/v1/models`.

### Option B: Developer (Console, Source & Smoke Tests)

#### 1. Start the Local Proxy from Console

```bash
python3 -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt
cp .env.example .env      # optional
python3 server/proxy.py
```

Verify health at `http://127.0.0.1:8765/health` or models at `http://127.0.0.1:8765/v1/models`.

#### 2. Build & Load the Extension from Source

```bash
python3 scripts/build_extensions.py
```

- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `extension/manifest.json` (or load from `dist/gemini-bridge-firefox.zip`).
- **Chrome / Edge / Brave / Arc / Opera / Vivaldi:** Extract `dist/gemini-bridge-chromium.zip`, open `chrome://extensions` (or equivalent), enable **Developer mode**, and click **Load unpacked**.

#### 3. Run Smoke Tests

```bash
python3 -m unittest discover -s tests -v
```

### Connect Cline in VS Code (Both Flows)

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

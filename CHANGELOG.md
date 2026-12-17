# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.1] - 2026-12-17

### Added
- Cross-browser Manifest V3 support for **Firefox** and **Chromium** browsers (Chrome, Edge, Brave, Arc, Opera, Vivaldi) via a shared `browser`/`chrome` compatibility layer.
- Toolbar **popup** with live connection status, **target Gemini tab/account switcher** (`/u/0`, `/u/1`, etc.), configurable WebSocket URL, optional auth token, and manual reconnect.
- Generated extension icons (`16`, `48`, `128` px) with zero external dependencies.
- Packaging script `scripts/build_extensions.py` generating `dist/gemini-bridge-firefox.zip` and `dist/gemini-bridge-chromium.zip`.
- One-click launchers: `scripts/start-bridge.command` (macOS), `scripts/start-bridge.sh` (Linux), and `scripts/start-bridge.bat` (Windows).
- `GET /health` endpoint, optional `GEMINI_BRIDGE_TOKEN` auth, env-based host/port/debug configuration, CORS hardening, and WebSocket `Origin` check.
- GitHub Actions CI workflow (including smoke tests and `gemini-bridge-bundle.zip` release packaging), issue templates (including DOM selector breakage), `LICENSE`, `CONTRIBUTING.md`, `docs/SECURITY.md`, `docs/TROUBLESHOOTING.md`, and `README.md`.

### Fixed
- Removed overlapping DOM selectors in `getResponseElements()` that could count a single Gemini reply multiple times.
- Preserved `/u/N/` account path when starting a new chat so multi-account sessions do not jump back to `/u/0/`.
- Extended `htmlToMarkdown()` to preserve links, blockquotes, horizontal rules, ordered lists, tables, and clean code fences.
- Replaced fragile non-greedy regex in `parse_tool_calls()` with balanced JSON decoding and debug logging so nested braces or code blocks inside tool arguments do not corrupt calls.
- Checked `WebSocket.OPEN` before sending responses/errors from the background script.

## [0.3.1] - Previous
- Always inject tool schemas on every turn for Cline tool-calling relay compatibility.
- Keep Firefox MV3 event page and WebSocket alive with port heartbeats and watchdog alarms.
- Initial FastAPI OpenAI-compatible proxy and Firefox MV3 extension.

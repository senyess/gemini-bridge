# Security Policy

## Local-Only Architecture

`gemini-bridge` runs entirely on your machine (`127.0.0.1` by default). No prompts, files, or responses are sent to any third-party server controlled by this project.

Data only moves between:
1. Your local client (e.g., Cline in VS Code) -> `http://127.0.0.1:8765/v1`
2. The local FastAPI proxy -> `ws://127.0.0.1:8765/ws`
3. Your browser extension -> your active `https://gemini.google.com` tab

## Built-in Protections

- **Loopback binding by default:** The server binds to `127.0.0.1`, not `0.0.0.0`.
- **CORS restriction:** Wildcard `*` with credentials is disabled. Only localhost/127.0.0.1 and explicitly configured origins (`GEMINI_BRIDGE_ALLOWED_ORIGINS`) are permitted.
- **WebSocket Origin check:** Connections to `/ws` are restricted to browser extension origins (`moz-extension://`, `chrome-extension://`, `safari-web-extension://`), loopback origins, or clients with no `Origin` header (local CLI tests).
- **Optional shared secret (`GEMINI_BRIDGE_TOKEN`):** When set, all `/v1/*` requests require `Authorization: Bearer <token>` (or `x-api-key: <token>`) and `/ws` requires `?token=<token>`.

## Hardening Recommendations

- Set `GEMINI_BRIDGE_TOKEN` if you share your machine or run untrusted local web apps.
- Never expose port `8765` to the public internet or change `GEMINI_BRIDGE_HOST` to `0.0.0.0` without TLS and authentication.
- Treat any code generated via the bridge as untrusted until reviewed, especially when using auto-approve in Cline.

## Terms of Service Notice

`gemini-bridge` is an unofficial, experimental project and is not affiliated with Google. Automating the Gemini web interface may violate Google's Terms of Service. Use it at your own risk and consider using the official Gemini API for production workloads.

## Reporting a Vulnerability

Please do not open public issues for security vulnerabilities. Contact the repository maintainer privately via GitHub Security Advisories.

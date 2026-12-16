# gemini-bridge

Puente local que expone una API compatible con OpenAI (`http://127.0.0.1:8765/v1`) usando una pestaña activa de Gemini en Firefox como motor, permitiendo conectar **Cline** en VS Code sin API Key.

## Arquitectura
`Cline (VS Code)` ──(HTTP/SSE)──▶ `Proxy Local (FastAPI)` ──(WebSocket)──▶ `Extensión Firefox` ──▶ `gemini.google.com`

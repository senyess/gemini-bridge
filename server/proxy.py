from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import re
import time
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

APP_VERSION = "0.4.1"


def _load_dotenv_file() -> None:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key:
                os.environ.setdefault(key, value)
    except OSError as exc:
        print(f"[CONFIG] Could not read .env: {exc}")


_load_dotenv_file()

HOST = os.getenv("GEMINI_BRIDGE_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.getenv("GEMINI_BRIDGE_PORT", "8765"))
AUTH_TOKEN = os.getenv("GEMINI_BRIDGE_TOKEN", "").strip()
DEBUG = os.getenv("GEMINI_BRIDGE_DEBUG", "0").strip().lower() in ("1", "true", "yes", "on")
EXTRA_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.getenv("GEMINI_BRIDGE_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]

LOOPBACK_ORIGIN_REGEX = r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$"
EXTENSION_SCHEMES = ("moz-extension://", "chrome-extension://", "safari-web-extension://")


def is_allowed_ws_origin(origin: Optional[str]) -> bool:
    if not origin:
        return True
    normalized = origin.strip().rstrip("/")
    if normalized.startswith(EXTENSION_SCHEMES):
        return True
    if normalized in EXTRA_ORIGINS:
        return True
    parsed = urlparse(normalized)
    return parsed.scheme in ("http", "https") and parsed.hostname in ("127.0.0.1", "localhost")


def verify_token(candidate: Optional[str]) -> bool:
    if not AUTH_TOKEN:
        return True
    if not candidate:
        return False
    return hmac.compare_digest(candidate.strip(), AUTH_TOKEN)


def require_http_auth(
    authorization: Optional[str] = Header(default=None),
    x_api_key: Optional[str] = Header(default=None, alias="x-api-key"),
) -> None:
    if not AUTH_TOKEN:
        return
    token = ""
    if authorization:
        scheme, _, value = authorization.partition(" ")
        token = value.strip() if scheme.lower() == "bearer" else authorization.strip()
    elif x_api_key:
        token = x_api_key.strip()
    if not verify_token(token):
        raise HTTPException(status_code=401, detail="Invalid or missing GEMINI_BRIDGE_TOKEN.")


app = FastAPI(title="gemini-bridge", version=APP_VERSION)

app.add_middleware(
    CORSMiddleware,
    allow_origins=EXTRA_ORIGINS,
    allow_origin_regex=LOOPBACK_ORIGIN_REGEX,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "x-api-key"],
)


class BridgeState:
    def __init__(self) -> None:
        self.active_ws: Optional[WebSocket] = None
        self.pending_future: Optional[asyncio.Future[str]] = None
        self.lock = asyncio.Lock()
        self.last_system_hash: str = ""


state = BridgeState()


class ChatCompletionRequest(BaseModel):
    model: str = "gemini-web"
    messages: list[dict[str, Any]]
    tools: Optional[list[dict[str, Any]]] = None
    tool_choice: Any = None
    stream: bool = False


def extract_text(content: Any) -> str:
    """Extrae texto plano tanto si Cline envía un string como una lista de bloques."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        return "\n".join(parts)
    return str(content)


def format_tools_prompt(tools: Optional[list[dict[str, Any]]]) -> str:
    """Convierte el esquema OpenAI de herramientas de Cline en un protocolo de relé para Gemini Web."""
    if not tools:
        return ""

    tool_descriptions: list[str] = []
    for tool in tools:
        fn = tool.get("function", {})
        name = fn.get("name", "")
        desc = fn.get("description", "").strip()
        params = json.dumps(fn.get("parameters", {}), ensure_ascii=False)
        if name:
            tool_descriptions.append(f"- **{name}**: {desc}\n  Parámetros JSON Schema: `{params}`")

    if not tool_descriptions:
        return ""

    joined_tools = "\n".join(tool_descriptions)
    return (
        "PROTOCOLO DE HERRAMIENTAS DE CLINE (RELÉ LOCAL):\n"
        "Esta conversación está conectada mediante `gemini-bridge` a Cline en VS Code. "
        "No ejecutas acciones por tu cuenta: cuando necesites inspeccionar el proyecto, leer o editar archivos "
        "o ejecutar comandos, responde emitiendo un bloque `tool_call` en JSON. "
        "Cline ejecutará esa llamada en el ordenador del usuario y te enviará la salida en el siguiente turno.\n\n"
        "FORMATO EXACTO PARA INVOCAR UNA HERRAMIENTA:\n"
        "```tool_call\n"
        '{"name": "nombre_exacto", "arguments": {"parametro": "valor"}}\n'
        "```\n"
        "Reglas estrictas:\n"
        "1. Emite UNA sola llamada `tool_call` por respuesta y espera el resultado antes de continuar.\n"
        "2. Usa únicamente los nombres exactos de la lista de abajo y respeta su JSON Schema.\n"
        "3. No respondas que no tienes acceso a archivos locales: emite el bloque `tool_call` para que Cline lo obtenga.\n"
        "4. Si ya completaste la tarea o no necesitas más herramientas, responde en texto normal.\n\n"
        f"HERRAMIENTAS DISPONIBLES:\n{joined_tools}"
    )


def build_prompt(
    messages: list[dict[str, Any]],
    tools: Optional[list[dict[str, Any]]],
) -> tuple[str, bool, bool, bool, str]:
    """Construye el prompt asegurando el envío del catálogo de herramientas en cada turno."""
    system_parts: list[str] = []
    conversation: list[dict[str, Any]] = []

    for msg in messages:
        role = msg.get("role", "")
        text = extract_text(msg.get("content", "")).strip()
        if role in ("system", "developer"):
            if text:
                system_parts.append(text)
        else:
            conversation.append(
                {
                    "role": role,
                    "text": text,
                    "tool_call_id": msg.get("tool_call_id", ""),
                    "name": msg.get("name", ""),
                }
            )

    user_turns = [m for m in conversation if m["role"] == "user"]
    has_prior_turns = any(m["role"] in ("assistant", "tool") for m in conversation)
    is_new_chat = (len(user_turns) <= 1) and (not has_prior_turns)

    system_raw = "\n\n".join(system_parts)
    system_hash = hashlib.sha256(system_raw.encode("utf-8")).hexdigest()[:16] if system_raw else ""
    inject_system = bool(system_raw) and (is_new_chat or system_hash != state.last_system_hash)

    if is_new_chat:
        latest_payload = user_turns[-1]["text"] if user_turns else ""
    else:
        last_assistant_idx = -1
        for idx, msg in enumerate(conversation):
            if msg["role"] == "assistant":
                last_assistant_idx = idx

        pending_msgs = conversation[last_assistant_idx + 1 :] if last_assistant_idx >= 0 else conversation[-1:]
        formatted_updates: list[str] = []

        for msg in pending_msgs:
            if msg["role"] == "tool":
                tool_label = msg["name"] or msg["tool_call_id"] or "herramienta"
                formatted_updates.append(
                    f"RESULTADO DE LA HERRAMIENTA ({tool_label}):\n"
                    f"```\n{msg['text']}\n```\n"
                    "Continúa con el siguiente paso usando otro bloque `tool_call` o finaliza explicando el resultado."
                )
            elif msg["role"] == "user" and msg["text"]:
                formatted_updates.append(msg["text"])

        latest_payload = "\n\n".join(formatted_updates)

    sections: list[str] = []
    if inject_system:
        sections.append(
            "INSTRUCCIONES DEL SISTEMA (síguelas estrictamente en toda esta conversación):\n"
            + system_raw
        )

    tools_block = format_tools_prompt(tools)
    if tools_block:
        sections.append(tools_block)

    sections.append(f"MENSAJE ACTUAL:\n{latest_payload}")
    return "\n\n---\n\n".join(sections), is_new_chat, inject_system, bool(tools_block), system_hash


def parse_tool_calls(
    response_text: str,
    tools: Optional[list[dict[str, Any]]],
) -> tuple[str, list[dict[str, Any]]]:
    """Detect ```tool_call``` (or tool JSON) fenced blocks with balanced JSON decoding."""
    valid_tool_names = {
        t.get("function", {}).get("name")
        for t in (tools or [])
        if isinstance(t, dict) and t.get("function", {}).get("name")
    }

    fence_opener = re.compile(r"```([a-zA-Z0-9_-]*)[ \t]*\r?\n?")
    decoder = json.JSONDecoder(strict=False)
    tool_calls: list[dict[str, Any]] = []
    spans_to_remove: list[tuple[int, int]] = []

    cursor = 0
    while cursor < len(response_text):
        match = fence_opener.search(response_text, cursor)
        if not match:
            break

        tag = (match.group(1) or "").lower()
        if tag not in ("", "tool_call", "json"):
            close_idx = response_text.find("```", match.end())
            cursor = (close_idx + 3) if close_idx != -1 else match.end()
            continue

        is_explicit_tag = tag == "tool_call"

        json_start = match.end()
        while json_start < len(response_text) and response_text[json_start].isspace():
            json_start += 1

        if json_start >= len(response_text) or response_text[json_start] != "{":
            close_idx = response_text.find("```", match.end())
            cursor = (close_idx + 3) if close_idx != -1 else match.end()
            continue

        try:
            parsed, json_end = decoder.raw_decode(response_text, json_start)
        except json.JSONDecodeError as exc:
            if is_explicit_tag or DEBUG:
                snippet = response_text[json_start : json_start + 160].replace("\n", " ")
                print(f"[PARSE_ERR] tag={tag or 'bare'} pos={json_start} err={exc} snippet={snippet!r}")
            cursor = match.end()
            continue

        after_json = json_end
        while after_json < len(response_text) and response_text[after_json].isspace():
            after_json += 1

        if not response_text.startswith("```", after_json):
            if is_explicit_tag and DEBUG:
                print(f"[PARSE_ERR] Missing closing code fence at pos={after_json}")
            cursor = json_end
            continue

        block_end = after_json + 3
        cursor = block_end

        if not isinstance(parsed, dict):
            continue

        fn_name = parsed.get("name")
        if not fn_name or not isinstance(fn_name, str):
            continue

        if valid_tool_names and fn_name not in valid_tool_names and not is_explicit_tag:
            continue

        arguments = parsed.get("arguments", {})
        args_str = arguments if isinstance(arguments, str) else json.dumps(arguments, ensure_ascii=False)

        tool_calls.append(
            {
                "id": f"call_{uuid.uuid4().hex[:12]}",
                "type": "function",
                "function": {
                    "name": fn_name,
                    "arguments": args_str,
                },
            }
        )
        spans_to_remove.append((match.start(), block_end))

    if not tool_calls:
        return response_text, []

    clean_parts: list[str] = []
    last_end = 0
    for start, end in spans_to_remove:
        clean_parts.append(response_text[last_end:start])
        last_end = end
    clean_parts.append(response_text[last_end:])
    clean_text = "".join(clean_parts).strip()

    return clean_text, tool_calls


@app.get("/health")
async def health() -> dict[str, Any]:
    """Lightweight health check for launchers, monitoring, and the browser popup."""
    return {
        "status": "ok",
        "version": APP_VERSION,
        "extension_connected": state.active_ws is not None,
        "auth_enabled": bool(AUTH_TOKEN),
    }


@app.get("/v1/models", dependencies=[Depends(require_http_auth)])
async def list_models() -> dict[str, Any]:
    """Endpoint requerido por Cline para validar la conexión."""
    return {
        "object": "list",
        "data": [
            {
                "id": "gemini-web",
                "object": "model",
                "created": int(time.time()),
                "owned_by": "gemini-bridge",
            }
        ],
    }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    origin = websocket.headers.get("origin")
    if not is_allowed_ws_origin(origin):
        print(f"[WS] Conexión rechazada por Origin no permitido: {origin!r}")
        await websocket.close(code=1008, reason="Disallowed Origin")
        return

    token = websocket.query_params.get("token")
    if not verify_token(token):
        print("[WS] Conexión rechazada por token inválido o ausente.")
        await websocket.close(code=1008, reason="Unauthorized")
        return

    await websocket.accept()
    previous_ws = state.active_ws
    state.active_ws = websocket
    if previous_ws is not None and previous_ws is not websocket:
        if state.pending_future and not state.pending_future.done():
            state.pending_future.set_exception(
                RuntimeError("La conexión WebSocket anterior fue reemplazada por una nueva.")
            )
        try:
            await previous_ws.close(code=1000, reason="Replaced by newer extension connection")
        except Exception:
            pass
    print("[WS] Extensión del navegador conectada.")

    try:
        while True:
            raw_data = await websocket.receive_text()
            try:
                payload = json.loads(raw_data)
            except json.JSONDecodeError as exc:
                if DEBUG:
                    print(f"[WS] JSON inválido recibido: {exc}")
                continue
            if not isinstance(payload, dict):
                continue
            msg_type = payload.get("type")

            if msg_type == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))
            elif msg_type == "response" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_result(payload.get("text", ""))
            elif msg_type == "error" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_exception(
                    RuntimeError(payload.get("error", "Error desconocido en la extensión"))
                )
    except WebSocketDisconnect:
        print("[WS] Extensión del navegador desconectada.")
    finally:
        if state.active_ws is websocket:
            state.active_ws = None
            if state.pending_future and not state.pending_future.done():
                state.pending_future.set_exception(
                    RuntimeError("Se perdió la conexión WebSocket con la extensión del navegador.")
                )


async def stream_openai_response(text: str, model: str, tool_calls: list[dict[str, Any]]):
    """Emite la respuesta (texto y/o tool_calls) en formato SSE compatible con Cline."""
    completion_id = f"chatcmpl-{uuid.uuid4().hex[:12]}"
    created = int(time.time())

    if text:
        chunk_size = 80
        for i in range(0, len(text), chunk_size):
            piece = text[i : i + chunk_size]
            chunk = {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": model,
                "choices": [
                    {
                        "index": 0,
                        "delta": {"content": piece},
                        "finish_reason": None,
                    }
                ],
            }
            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
            await asyncio.sleep(0.01)

    if tool_calls:
        for idx, tc in enumerate(tool_calls):
            tc_chunk = {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": model,
                "choices": [
                    {
                        "index": 0,
                        "delta": {
                            "role": "assistant",
                            "tool_calls": [
                                {
                                    "index": idx,
                                    "id": tc["id"],
                                    "type": "function",
                                    "function": {
                                        "name": tc["function"]["name"],
                                        "arguments": tc["function"]["arguments"],
                                    },
                                }
                            ],
                        },
                        "finish_reason": None,
                    }
                ],
            }
            yield f"data: {json.dumps(tc_chunk, ensure_ascii=False)}\n\n"

        final_chunk = {
            "id": completion_id,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}],
        }
        yield f"data: {json.dumps(final_chunk)}\n\n"
        yield "data: [DONE]\n\n"
        return

    final_chunk = {
        "id": completion_id,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
    }
    yield f"data: {json.dumps(final_chunk)}\n\n"
    yield "data: [DONE]\n\n"


@app.post("/v1/chat/completions", dependencies=[Depends(require_http_auth)])
async def chat_completions(req: ChatCompletionRequest) -> Any:
    if state.active_ws is None:
        raise HTTPException(
            status_code=503,
            detail="La extensión del navegador no está conectada al bridge. Abre gemini.google.com y verifica la extensión.",
        )

    tool_names = [t.get("function", {}).get("name", "?") for t in (req.tools or [])]
    prompt_text, is_new_chat, inject_sys, tools_sent, sys_hash = build_prompt(req.messages, req.tools)
    print(
        f"[REQ] new_chat={is_new_chat} | sys={inject_sys} | tools_sent={tools_sent} "
        f"| len={len(prompt_text)} | tools={tool_names}"
    )

    async with state.lock:
        ws = state.active_ws
        if ws is None:
            raise HTTPException(
                status_code=503,
                detail="La extensión del navegador se desconectó antes de enviar el prompt.",
            )
        loop = asyncio.get_running_loop()
        state.pending_future = loop.create_future()

        try:
            await ws.send_text(
                json.dumps(
                    {
                        "type": "prompt",
                        "prompt": prompt_text,
                        "new_chat": is_new_chat,
                    },
                    ensure_ascii=False,
                )
            )
            raw_reply = await asyncio.wait_for(state.pending_future, timeout=300.0)
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Tiempo de espera agotado en Gemini.") from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        finally:
            state.pending_future = None

    if inject_sys:
        state.last_system_hash = sys_hash

    clean_text, tool_calls = parse_tool_calls(raw_reply, req.tools)
    preview = raw_reply.replace("\n", " ")[:140]
    print(
        f"[RES] len={len(raw_reply)} | tool_calls={[tc['function']['name'] for tc in tool_calls]} "
        f"| preview={preview!r}"
    )

    if req.stream:
        return StreamingResponse(
            stream_openai_response(clean_text, req.model, tool_calls),
            media_type="text/event-stream",
        )

    message_payload: dict[str, Any] = {
        "role": "assistant",
        "content": clean_text or None,
    }
    if tool_calls:
        message_payload["tool_calls"] = tool_calls

    return {
        "id": f"chatcmpl-{uuid.uuid4().hex[:12]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": req.model,
        "choices": [
            {
                "index": 0,
                "message": message_payload,
                "finish_reason": "tool_calls" if tool_calls else "stop",
            }
        ],
    }


if __name__ == "__main__":
    import uvicorn

    auth_status = "enabled" if AUTH_TOKEN else "disabled"
    print(
        f"[gemini-bridge v{APP_VERSION}] http://{HOST}:{PORT}/v1 | ws://{HOST}:{PORT}/ws "
        f"| auth={auth_status} | debug={DEBUG}"
    )
    uvicorn.run(app, host=HOST, port=PORT)
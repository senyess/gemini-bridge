import asyncio
import json
import time
import uuid
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

app = FastAPI(title="gemini-bridge", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class BridgeState:
    def __init__(self) -> None:
        self.active_ws: WebSocket | None = None
        self.pending_future: asyncio.Future[str] | None = None
        self.lock = asyncio.Lock()


state = BridgeState()


class ChatCompletionRequest(BaseModel):
    model: str = "gemini-web"
    messages: list[dict[str, Any]]
    stream: bool = False


def extract_text(content: Any) -> str:
    """Extrae texto plano tanto si Cline envía un string como una lista de bloques."""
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


def build_prompt(messages: list[dict[str, Any]]) -> tuple[str, bool]:
    """Construye el prompt óptimo y determina si requiere iniciar un chat nuevo."""
    system_parts: list[str] = []
    conversation: list[dict[str, str]] = []

    for msg in messages:
        role = msg.get("role", "")
        text = extract_text(msg.get("content", "")).strip()
        if not text:
            continue
        if role == "system":
            system_parts.append(text)
        else:
            conversation.append({"role": role, "text": text})

    user_turns = [m for m in conversation if m["role"] == "user"]
    is_new_chat = len(user_turns) <= 1
    last_message = conversation[-1]["text"] if conversation else ""

    if is_new_chat and system_parts:
        full_system = "\n\n".join(system_parts)
        prompt = (
            f"INSTRUCCIONES DEL SISTEMA (síguelas estrictamente en toda esta conversación):\n"
            f"{full_system}\n\n"
            f"---\n"
            f"TAREA DEL USUARIO:\n{last_message}"
        )
        return prompt, True

    return last_message, False


@app.get("/v1/models")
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
    await websocket.accept()
    state.active_ws = websocket
    print("[WS] Extensión de Firefox conectada.")

    try:
        while True:
            raw_data = await websocket.receive_text()
            payload = json.loads(raw_data)
            msg_type = payload.get("type")

            if msg_type == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))
            elif msg_type == "response" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_result(payload.get("text", ""))
            elif msg_type == "error" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_exception(
                    RuntimeError(payload.get("error", "Error desconocido en Firefox"))
                )

            if msg_type == "response" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_result(payload.get("text", ""))
            elif msg_type == "error" and state.pending_future and not state.pending_future.done():
                state.pending_future.set_exception(
                    RuntimeError(payload.get("error", "Error desconocido en Firefox"))
                )
    except WebSocketDisconnect:
        print("[WS] Extensión de Firefox desconectada.")
    finally:
        if state.active_ws is websocket:
            state.active_ws = None
        if state.pending_future and not state.pending_future.done():
            state.pending_future.set_exception(
                RuntimeError("Se perdió la conexión WebSocket con Firefox.")
            )


async def stream_openai_response(text: str, model: str):
    """Emite la respuesta en formato Server-Sent Events (SSE) compatible con Cline."""
    completion_id = f"chatcmpl-{uuid.uuid4().hex[:12]}"
    created = int(time.time())

    chunk_size = 80
    for i in range(0, max(len(text), 1), chunk_size):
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

    final_chunk = {
        "id": completion_id,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
    }
    yield f"data: {json.dumps(final_chunk)}\n\n"
    yield "data: [DONE]\n\n"


@app.post("/v1/chat/completions")
async def chat_completions(req: ChatCompletionRequest) -> Any:
    if state.active_ws is None:
        raise HTTPException(
            status_code=503,
            detail="Firefox no está conectado al bridge. Abre gemini.google.com y verifica la extensión.",
        )

    prompt_text, is_new_chat = build_prompt(req.messages)

    async with state.lock:
        loop = asyncio.get_running_loop()
        state.pending_future = loop.create_future()

        try:
            await state.active_ws.send_text(
                json.dumps(
                    {
                        "type": "prompt",
                        "prompt": prompt_text,
                        "new_chat": is_new_chat,
                    },
                    ensure_ascii=False,
                )
            )
            response_text = await asyncio.wait_for(state.pending_future, timeout=300.0)
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Tiempo de espera agotado en Gemini.") from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        finally:
            state.pending_future = None

    if req.stream:
        return StreamingResponse(
            stream_openai_response(response_text, req.model),
            media_type="text/event-stream",
        )

    return {
        "id": f"chatcmpl-{uuid.uuid4().hex[:12]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": req.model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": response_text},
                "finish_reason": "stop",
            }
        ],
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)

const WS_URL = "ws://127.0.0.1:8765/ws";
let socket = null;
let reconnectTimer = null;

function notifyGeminiTab(message) {
  browser.tabs.query({ url: "https://gemini.google.com/*" }).then((tabs) => {
    if (tabs.length > 0) {
      browser.tabs.sendMessage(tabs[0].id, message).catch(() => {});
    }
  });
}

function connectWebSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  socket = new WebSocket(WS_URL);

  socket.onopen = () => {
    console.log("[gemini-bridge] Conectado al servidor proxy local.");
    notifyGeminiTab({ type: "bridge_status", connected: true });
  };

  socket.onmessage = async (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (err) {
      console.error("[gemini-bridge] JSON inválido recibido:", err);
      return;
    }

    if (payload.type === "prompt") {
      try {
        const tabs = await browser.tabs.query({ url: "https://gemini.google.com/*" });
        if (tabs.length === 0) {
          throw new Error("No hay ninguna pestaña abierta con https://gemini.google.com");
        }

        // Prioriza una pestaña activa si hay varias abiertas
        const targetTab = tabs.find((t) => t.active) || tabs[0];

        const result = await browser.tabs.sendMessage(targetTab.id, {
          type: "execute_prompt",
          prompt: payload.prompt,
          new_chat: Boolean(payload.new_chat),
        });

        if (result && result.ok) {
          socket.send(JSON.stringify({ type: "response", text: result.text }));
        } else {
          socket.send(
            JSON.stringify({
              type: "error",
              error: (result && result.error) || "Error al procesar el prompt en Gemini.",
            })
          );
        }
      } catch (err) {
        socket.send(
          JSON.stringify({
            type: "error",
            error: err.message || "No se pudo comunicar con la pestaña de Gemini.",
          })
        );
      }
    }
  };

  socket.onclose = () => {
    notifyGeminiTab({ type: "bridge_status", connected: false });
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWebSocket, 3000);
  };

  socket.onerror = () => {
    socket.close();
  };
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg.type === "query_status") {
    return Promise.resolve({
      connected: Boolean(socket && socket.readyState === WebSocket.OPEN),
    });
  }
});

connectWebSocket();

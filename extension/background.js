const WS_URL = "ws://127.0.0.1:8765/ws";
let socket = null;
let reconnectTimer = null;
let pingTimer = null;

function notifyGeminiTabs(message) {
  browser.tabs.query({ url: "https://gemini.google.com/*" }).then((tabs) => {
    for (const tab of tabs) {
      browser.tabs.sendMessage(tab.id, message).catch(() => {});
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
    notifyGeminiTabs({ type: "bridge_status", connected: true });

    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "ping" }));
      }
    }, 20000);
  };

  socket.onmessage = async (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (err) {
      console.error("[gemini-bridge] JSON inválido recibido:", err);
      return;
    }

    if (payload.type === "pong") {
      return;
    }

    if (payload.type === "prompt") {
      try {
        const tabs = await browser.tabs.query({ url: "https://gemini.google.com/*" });
        if (tabs.length === 0) {
          throw new Error("No hay ninguna pestaña abierta con https://gemini.google.com");
        }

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
    clearInterval(pingTimer);
    notifyGeminiTabs({ type: "bridge_status", connected: false });
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWebSocket, 3000);
  };

  socket.onerror = () => {
    socket.close();
  };
}

// Puerto persistente desde content.js para impedir que Firefox suspenda el Event Page
browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-bridge-keepalive") return;

  connectWebSocket();

  port.onMessage.addListener((msg) => {
    if (msg.type === "heartbeat") {
      connectWebSocket();
      port.postMessage({
        type: "bridge_status",
        connected: Boolean(socket && socket.readyState === WebSocket.OPEN),
      });
    }
  });
});

// Alarma periódica de respaldo en Manifest V3
browser.alarms.create("bridge-watchdog", { periodInMinutes: 0.5 });
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "bridge-watchdog") {
    connectWebSocket();
  }
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg.type === "query_status") {
    connectWebSocket();
    return Promise.resolve({
      connected: Boolean(socket && socket.readyState === WebSocket.OPEN),
    });
  }
});

connectWebSocket();
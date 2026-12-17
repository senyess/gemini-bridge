const ext = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

const DEFAULT_CONFIG = {
  wsUrl: "ws://127.0.0.1:8765/ws",
  authToken: "",
  targetTabId: null,
};

const GEMINI_URL_PATTERN = "https://gemini.google.com/*";

let config = { ...DEFAULT_CONFIG };
let configLoaded = false;
let socket = null;
let reconnectTimer = null;
let pingTimer = null;
let lastError = "";
let isManuallyClosing = false;
let isBusy = false;

function isSocketOpen() {
  return Boolean(socket && socket.readyState === WebSocket.OPEN);
}

function safeSendSocket(payload) {
  if (!isSocketOpen()) {
    console.warn("[gemini-bridge] Dropped outbound message because WebSocket is not open:", payload.type);
    return false;
  }
  try {
    socket.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    console.error("[gemini-bridge] Failed to send WebSocket message:", err);
    return false;
  }
}

function extractAccountLabel(url) {
  if (!url) return "/app";
  const match = url.match(/\/u\/(\d+)/);
  return match ? `/u/${match[1]}` : "default";
}

function buildWebSocketUrl(baseUrl, authToken) {
  const raw = (baseUrl || DEFAULT_CONFIG.wsUrl).trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("WebSocket URL must start with ws:// or wss://");
  }
  if (authToken && authToken.trim()) {
    parsed.searchParams.set("token", authToken.trim());
  }
  return parsed.toString();
}

function buildHealthUrl(baseUrl) {
  const parsed = new URL((baseUrl || DEFAULT_CONFIG.wsUrl).trim());
  parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  parsed.pathname = "/health";
  parsed.search = "";
  return parsed.toString();
}

async function loadConfig() {
  if (configLoaded) return config;
  try {
    const stored = await ext.storage.local.get(["wsUrl", "authToken", "targetTabId"]);
    config = {
      wsUrl: typeof stored.wsUrl === "string" && stored.wsUrl.trim() ? stored.wsUrl.trim() : DEFAULT_CONFIG.wsUrl,
      authToken: typeof stored.authToken === "string" ? stored.authToken.trim() : "",
      targetTabId: typeof stored.targetTabId === "number" ? stored.targetTabId : null,
    };
  } catch (err) {
    console.warn("[gemini-bridge] Could not read storage, using defaults:", err);
    config = { ...DEFAULT_CONFIG };
  }
  configLoaded = true;
  return config;
}

async function saveConfig(partial) {
  await loadConfig();
  config = { ...config, ...partial };
  await ext.storage.local.set({
    wsUrl: config.wsUrl,
    authToken: config.authToken,
    targetTabId: config.targetTabId,
  });
  return config;
}

async function listGeminiTabs() {
  const tabs = await ext.tabs.query({ url: GEMINI_URL_PATTERN });
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.title || "Gemini",
    url: tab.url || "",
    active: Boolean(tab.active),
    account: extractAccountLabel(tab.url || ""),
  }));
}

function notifyGeminiTabs(message) {
  ext.tabs
    .query({ url: GEMINI_URL_PATTERN })
    .then((tabs) => {
      for (const tab of tabs) {
        Promise.resolve(ext.tabs.sendMessage(tab.id, message)).catch(() => {});
      }
    })
    .catch(() => {});
}

async function resolveTargetTab() {
  const tabs = await ext.tabs.query({ url: GEMINI_URL_PATTERN });
  if (tabs.length === 0) {
    throw new Error("No open https://gemini.google.com tab found.");
  }

  if (config.targetTabId !== null) {
    const pinned = tabs.find((t) => t.id === config.targetTabId);
    if (pinned) {
      return pinned;
    }
    await saveConfig({ targetTabId: null });
  }

  return tabs.find((t) => t.active) || tabs[0];
}

function scheduleReconnect(delayMs = 3000) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    connectWebSocket();
  }, delayMs);
}

function disconnectWebSocket() {
  clearInterval(pingTimer);
  pingTimer = null;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (socket) {
    isManuallyClosing = true;
    try {
      socket.close(1000, "Reconnecting");
    } catch (_) {}
    socket = null;
  }
}

async function connectWebSocket(force = false) {
  await loadConfig();

  if (force) {
    disconnectWebSocket();
  } else if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  let targetUrl;
  try {
    targetUrl = buildWebSocketUrl(config.wsUrl, config.authToken);
  } catch (err) {
    lastError = err.message || "Invalid WebSocket URL.";
    notifyGeminiTabs({ type: "bridge_status", connected: false });
    return;
  }

  isManuallyClosing = false;
  let ws;
  try {
    ws = new WebSocket(targetUrl);
  } catch (err) {
    lastError = err.message || "Could not open WebSocket.";
    scheduleReconnect(5000);
    return;
  }

  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    lastError = "";
    console.log("[gemini-bridge] Connected to local proxy server.");
    notifyGeminiTabs({ type: "bridge_status", connected: true });

    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      safeSendSocket({ type: "ping" });
    }, 20000);
  };

  ws.onmessage = async (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (err) {
      console.error("[gemini-bridge] Invalid JSON received:", err);
      return;
    }

    if (!payload || typeof payload !== "object") return;
    if (payload.type === "pong") return;

    if (payload.type === "prompt") {
      if (isBusy) {
        safeSendSocket({
          type: "error",
          error: "Bridge is currently busy processing another prompt. Please retry shortly.",
        });
        return;
      }
      isBusy = true;
      try {
        const targetTab = await resolveTargetTab();
        const result = await ext.tabs.sendMessage(targetTab.id, {
          type: "execute_prompt",
          prompt: payload.prompt,
          new_chat: Boolean(payload.new_chat),
        });

        if (result && result.ok) {
          safeSendSocket({ type: "response", text: result.text });
        } else {
          safeSendSocket({
            type: "error",
            error: (result && result.error) || "Error processing prompt in Gemini.",
          });
        }
      } catch (err) {
        safeSendSocket({
          type: "error",
          error: err && err.message ? err.message : "Could not communicate with the Gemini tab.",
        });
      } finally {
        isBusy = false;
      }
    }
  };

  ws.onclose = (event) => {
    if (socket !== ws) return;
    clearInterval(pingTimer);
    pingTimer = null;
    socket = null;
    if (event && event.code === 1008) {
      lastError = event.reason || "Connection rejected (check Origin/token).";
    } else if (!isManuallyClosing && !lastError) {
      lastError = "Disconnected from local proxy.";
    }
    notifyGeminiTabs({ type: "bridge_status", connected: false });
    if (!isManuallyClosing) {
      scheduleReconnect(event && event.code === 1008 ? 10000 : 3000);
    }
  };

  ws.onerror = () => {
    if (socket !== ws) return;
    if (!lastError) {
      lastError = "WebSocket connection error.";
    }
    try {
      ws.close();
    } catch (_) {}
  };
}

async function getBridgeState() {
  await loadConfig();
  const tabs = await listGeminiTabs().catch(() => []);
  const validPinned = config.targetTabId !== null && tabs.some((t) => t.id === config.targetTabId);
  return {
    connected: isSocketOpen(),
    busy: isBusy,
    lastError,
    config: {
      wsUrl: config.wsUrl,
      authToken: config.authToken,
      targetTabId: validPinned ? config.targetTabId : null,
    },
    healthUrl: (() => {
      try {
        return buildHealthUrl(config.wsUrl);
      } catch (_) {
        return "";
      }
    })(),
    tabs,
  };
}

// Keepalive port from content.js so Firefox MV3 event page & Chromium service worker stay awake
ext.runtime.onConnect.addListener((port) => {
  if (port.name !== "gemini-bridge-keepalive") return;

  connectWebSocket();

  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "heartbeat") {
      connectWebSocket();
      try {
        port.postMessage({
          type: "bridge_status",
          connected: isSocketOpen(),
        });
      } catch (_) {}
    }
  });
});

// Watchdog alarm backup for MV3 lifecycle
ext.alarms.create("bridge-watchdog", { periodInMinutes: 0.5 });
ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "bridge-watchdog") {
    connectWebSocket();
  }
});

async function handleRuntimeMessage(msg) {
  if (!msg || typeof msg !== "object") {
    return { ok: false, error: "Invalid message." };
  }

  if (msg.type === "query_status") {
    connectWebSocket();
    return { connected: isSocketOpen() };
  }

  if (msg.type === "get_state") {
    return getBridgeState();
  }

  if (msg.type === "set_config") {
    const nextWsUrl = typeof msg.wsUrl === "string" ? msg.wsUrl.trim() : DEFAULT_CONFIG.wsUrl;
    const nextAuthToken = typeof msg.authToken === "string" ? msg.authToken.trim() : "";
    buildWebSocketUrl(nextWsUrl, nextAuthToken);
    await saveConfig({ wsUrl: nextWsUrl, authToken: nextAuthToken });
    await connectWebSocket(true);
    return getBridgeState();
  }

  if (msg.type === "set_target_tab") {
    const nextTabId = typeof msg.targetTabId === "number" ? msg.targetTabId : null;
    await saveConfig({ targetTabId: nextTabId });
    return getBridgeState();
  }

  if (msg.type === "reconnect") {
    lastError = "";
    await connectWebSocket(true);
    return getBridgeState();
  }

  return { ok: false, error: `Unknown message type: ${msg.type}` };
}

ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handleRuntimeMessage(msg)
    .then((result) => sendResponse(result))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err && err.message ? err.message : String(err),
      })
    );
  return true;
});

ext.tabs.onRemoved.addListener((tabId) => {
  if (config.targetTabId === tabId) {
    saveConfig({ targetTabId: null }).catch(() => {});
  }
});

connectWebSocket();
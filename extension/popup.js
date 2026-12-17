(() => {
  const ext = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

  const els = {
    versionLabel: document.getElementById("version-label"),
    statusPill: document.getElementById("status-pill"),
    errorBanner: document.getElementById("error-banner"),
    checkHealthBtn: document.getElementById("check-health-btn"),
    healthStatus: document.getElementById("health-status"),
    tabSelect: document.getElementById("tab-select"),
    refreshTabsBtn: document.getElementById("refresh-tabs-btn"),
    tabHint: document.getElementById("tab-hint"),
    configForm: document.getElementById("config-form"),
    wsUrlInput: document.getElementById("ws-url-input"),
    authTokenInput: document.getElementById("auth-token-input"),
    toggleTokenBtn: document.getElementById("toggle-token-btn"),
    saveBtn: document.getElementById("save-btn"),
    reconnectBtn: document.getElementById("reconnect-btn"),
    feedbackMsg: document.getElementById("feedback-msg"),
  };

  let currentHealthUrl = "http://127.0.0.1:8765/health";
  let feedbackTimer = null;

  function sendRuntimeMessage(message) {
    if (typeof globalThis.browser !== "undefined" && globalThis.browser.runtime) {
      return globalThis.browser.runtime.sendMessage(message);
    }
    return new Promise((resolve, reject) => {
      globalThis.chrome.runtime.sendMessage(message, (response) => {
        const lastErr = globalThis.chrome.runtime && globalThis.chrome.runtime.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message));
          return;
        }
        resolve(response);
      });
    });
  }

  function showFeedback(text, isError = false) {
    els.feedbackMsg.textContent = text;
    els.feedbackMsg.style.color = isError ? "var(--err-text)" : "var(--muted)";
    clearTimeout(feedbackTimer);
    if (text) {
      feedbackTimer = setTimeout(() => {
        els.feedbackMsg.textContent = "";
      }, 3500);
    }
  }

  function showError(message) {
    if (message) {
      els.errorBanner.textContent = message;
      els.errorBanner.classList.remove("hidden");
    } else {
      els.errorBanner.textContent = "";
      els.errorBanner.classList.add("hidden");
    }
  }

  function setPillState(connected, busy) {
    els.statusPill.classList.remove("pill-connected", "pill-busy", "pill-disconnected");
    if (busy) {
      els.statusPill.classList.add("pill-busy");
      els.statusPill.textContent = "Busy";
    } else if (connected) {
      els.statusPill.classList.add("pill-connected");
      els.statusPill.textContent = "Connected";
    } else {
      els.statusPill.classList.add("pill-disconnected");
      els.statusPill.textContent = "Disconnected";
    }
  }

  function renderTabs(tabs, targetTabId) {
    const list = Array.isArray(tabs) ? tabs : [];
    els.tabSelect.textContent = "";

    const autoOpt = document.createElement("option");
    autoOpt.value = "";
    autoOpt.textContent = "Auto (active or first Gemini tab)";
    els.tabSelect.appendChild(autoOpt);

    for (const tab of list) {
      const opt = document.createElement("option");
      opt.value = String(tab.id);
      const accountTag = tab.account ? `[${tab.account}] ` : "";
      const activeTag = tab.active ? " (active)" : "";
      const labelTitle = (tab.title || "Gemini").slice(0, 48);
      opt.textContent = `${accountTag}${labelTitle}${activeTag}`;
      els.tabSelect.appendChild(opt);
    }

    els.tabSelect.value = targetTabId !== null && targetTabId !== undefined ? String(targetTabId) : "";

    if (list.length === 0) {
      els.tabHint.textContent = "Open https://gemini.google.com to attach a tab.";
    } else if (targetTabId !== null && targetTabId !== undefined) {
      els.tabHint.textContent = `Pinned to tab #${targetTabId} (${list.length} open).`;
    } else {
      els.tabHint.textContent = `${list.length} Gemini tab${list.length === 1 ? "" : "s"} detected (auto mode).`;
    }
  }

  function applyState(state, syncInputs = false) {
    if (!state || state.ok === false) {
      showError((state && state.error) || "Could not read bridge state.");
      return;
    }

    setPillState(Boolean(state.connected), Boolean(state.busy));
    showError(state.lastError || "");

    if (state.healthUrl) {
      currentHealthUrl = state.healthUrl;
    }

    const cfg = state.config || {};
    if (syncInputs) {
      els.wsUrlInput.value = cfg.wsUrl || "ws://127.0.0.1:8765/ws";
      els.authTokenInput.value = cfg.authToken || "";
    }

    renderTabs(state.tabs, cfg.targetTabId);
  }

  async function loadState(syncInputs = false) {
    try {
      const state = await sendRuntimeMessage({ type: "get_state" });
      applyState(state, syncInputs);
    } catch (err) {
      showError(err && err.message ? err.message : "Extension background unavailable.");
    }
  }

  async function checkHealth() {
    if (!currentHealthUrl) {
      els.healthStatus.textContent = "Invalid proxy URL.";
      return;
    }

    els.checkHealthBtn.disabled = true;
    els.healthStatus.textContent = "Checking local proxy…";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);

    try {
      const res = await fetch(currentHealthUrl, {
        method: "GET",
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        els.healthStatus.textContent = `Proxy responded HTTP ${res.status}.`;
        return;
      }
      const data = await res.json();
      const authLabel = data.auth_enabled ? "token required" : "no token";
      const wsLabel = data.extension_connected ? "WS attached" : "WS waiting";
      els.healthStatus.textContent = `Online v${data.version || "?"} · ${wsLabel} · ${authLabel}`;
    } catch (err) {
      const msg = err && err.name === "AbortError" ? "Health check timed out." : "Proxy offline or unreachable.";
      els.healthStatus.textContent = msg;
    } finally {
      clearTimeout(timer);
      els.checkHealthBtn.disabled = false;
    }
  }

  els.configForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const wsUrl = els.wsUrlInput.value.trim();
    const authToken = els.authTokenInput.value.trim();

    if (!/^wss?:\/\//i.test(wsUrl)) {
      showFeedback("URL must start with ws:// or wss://", true);
      return;
    }

    els.saveBtn.disabled = true;
    try {
      const state = await sendRuntimeMessage({ type: "set_config", wsUrl, authToken });
      applyState(state, true);
      if (state && state.ok === false) {
        showFeedback(state.error || "Could not save settings.", true);
      } else {
        showFeedback("Saved and reconnecting…");
        setTimeout(() => {
          loadState(false);
          checkHealth();
        }, 600);
      }
    } catch (err) {
      showFeedback(err && err.message ? err.message : "Save failed.", true);
    } finally {
      els.saveBtn.disabled = false;
    }
  });

  els.reconnectBtn.addEventListener("click", async () => {
    els.reconnectBtn.disabled = true;
    try {
      const state = await sendRuntimeMessage({ type: "reconnect" });
      applyState(state, false);
      showFeedback("Reconnecting…");
      setTimeout(() => {
        loadState(false);
        checkHealth();
      }, 600);
    } catch (err) {
      showFeedback(err && err.message ? err.message : "Reconnect failed.", true);
    } finally {
      els.reconnectBtn.disabled = false;
    }
  });

  els.tabSelect.addEventListener("change", async () => {
    const raw = els.tabSelect.value;
    const targetTabId = raw ? Number.parseInt(raw, 10) : null;
    try {
      const state = await sendRuntimeMessage({
        type: "set_target_tab",
        targetTabId: Number.isFinite(targetTabId) ? targetTabId : null,
      });
      applyState(state, false);
      showFeedback(targetTabId ? `Pinned to tab #${targetTabId}` : "Using auto tab selection");
    } catch (err) {
      showFeedback(err && err.message ? err.message : "Could not pin tab.", true);
    }
  });

  els.refreshTabsBtn.addEventListener("click", () => {
    loadState(false);
    showFeedback("Tabs refreshed");
  });

  els.checkHealthBtn.addEventListener("click", checkHealth);

  els.toggleTokenBtn.addEventListener("click", () => {
    const hidden = els.authTokenInput.type === "password";
    els.authTokenInput.type = hidden ? "text" : "password";
    els.toggleTokenBtn.textContent = hidden ? "Hide" : "Show";
    els.toggleTokenBtn.setAttribute("aria-label", hidden ? "Hide token" : "Show token");
  });

  const manifest = ext.runtime && typeof ext.runtime.getManifest === "function" ? ext.runtime.getManifest() : null;
  if (manifest && manifest.version) {
    els.versionLabel.textContent = `v${manifest.version}`;
  }

  loadState(true).then(checkHealth);
  setInterval(() => loadState(false), 2500);
})();

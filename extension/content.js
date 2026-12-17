(() => {
  if (globalThis.__GEMINI_BRIDGE_LOADED__) return;
  globalThis.__GEMINI_BRIDGE_LOADED__ = true;

  const ext = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // --- Indicador visual de estado en pantalla ---
  function createStatusBadge() {
    if (!document.body || document.getElementById("gemini-bridge-badge")) return;
    const badge = document.createElement("div");
    badge.id = "gemini-bridge-badge";
    Object.assign(badge.style, {
      position: "fixed",
      bottom: "14px",
      right: "14px",
      zIndex: "999999",
      padding: "6px 12px",
      borderRadius: "999px",
      fontSize: "12px",
      fontFamily: "system-ui, sans-serif",
      fontWeight: "600",
      color: "#fff",
      backgroundColor: "#6b7280",
      boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
      pointerEvents: "none",
      transition: "background-color 0.2s ease",
    });
    badge.textContent = "Bridge: desconectado";
    document.body.appendChild(badge);
  }

  function updateBadge(text, color) {
    createStatusBadge();
    const badge = document.getElementById("gemini-bridge-badge");
    if (!badge) return;
    badge.textContent = text;
    badge.style.backgroundColor = color;
  }

  // --- Puerto persistente para mantener activo el background en MV3 (Firefox y Chromium) ---
  let keepAlivePort = null;
  let heartbeatInterval = null;

  function initKeepAlivePort() {
    try {
      keepAlivePort = ext.runtime.connect({ name: "gemini-bridge-keepalive" });

      keepAlivePort.onMessage.addListener((msg) => {
        if (msg && msg.type === "bridge_status") {
          updateBadge(
            msg.connected ? "Bridge: conectado" : "Bridge: desconectado",
            msg.connected ? "#16a34a" : "#6b7280"
          );
        }
      });

      keepAlivePort.onDisconnect.addListener(() => {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
        keepAlivePort = null;
        setTimeout(initKeepAlivePort, 1000);
      });

      keepAlivePort.postMessage({ type: "heartbeat" });
      clearInterval(heartbeatInterval);
      heartbeatInterval = setInterval(() => {
        if (!keepAlivePort) return;
        try {
          keepAlivePort.postMessage({ type: "heartbeat" });
        } catch (_) {
          clearInterval(heartbeatInterval);
          heartbeatInterval = null;
          keepAlivePort = null;
        }
      }, 20000);
    } catch (_) {
      keepAlivePort = null;
      setTimeout(initKeepAlivePort, 2000);
    }
  }

  initKeepAlivePort();

  // --- Utilidades del DOM de Gemini ---
  function getEditor() {
    return (
      document.querySelector('div.ql-editor[contenteditable="true"]') ||
      document.querySelector('div[role="textbox"][contenteditable="true"]') ||
      document.querySelector('rich-textarea div[contenteditable="true"]')
    );
  }

  function getSendButton() {
    return (
      document.querySelector("button.send-button") ||
      document.querySelector('button[aria-label*="Enviar"]') ||
      document.querySelector('button[aria-label*="Send"]')
    );
  }

  function isGenerating() {
    return Boolean(
      document.querySelector('button[aria-label*="Detener"]') ||
      document.querySelector('button[aria-label*="Stop"]') ||
      document.querySelector(".stop-icon")
    );
  }

  function getResponseElements() {
    const primary = Array.from(document.querySelectorAll("model-response message-content"));
    if (primary.length > 0) return primary;
    const secondary = Array.from(document.querySelectorAll("model-response .markdown"));
    if (secondary.length > 0) return secondary;
    return Array.from(document.querySelectorAll(".model-response-text"));
  }

  async function startNewChatIfNeeded(newChat) {
    if (!newChat) return;
    const existingResponses = getResponseElements();
    if (existingResponses.length === 0) return;

    const accountMatch = window.location.pathname.match(/^(\/u\/\d+)/);
    const accountPrefix = accountMatch ? accountMatch[1] : "";
    const expectedAppPath = `${accountPrefix}/app`;

    let newChatBtn =
      document.querySelector('button[aria-label*="Nueva conversación"]') ||
      document.querySelector('button[aria-label*="New chat"]') ||
      document.querySelector('a[aria-label*="Nueva conversación"]') ||
      document.querySelector('a[aria-label*="New chat"]');

    if (!newChatBtn) {
      const appLinks = Array.from(document.querySelectorAll('a[href*="/app"]'));
      newChatBtn = appLinks.find((link) => {
        try {
          const url = new URL(link.getAttribute("href") || "", window.location.origin);
          return url.pathname === expectedAppPath;
        } catch (_) {
          return false;
        }
      });
    }

    if (newChatBtn) {
      newChatBtn.click();
      await sleep(1000);
    }
  }

  async function insertPromptText(editor, text) {
    editor.focus();
    editor.textContent = "";
    editor.dispatchEvent(new Event("input", { bubbles: true }));

    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", text);
    const pasteEvent = new ClipboardEvent("paste", {
      clipboardData: dataTransfer,
      bubbles: true,
      cancelable: true,
    });

    const handled = !editor.dispatchEvent(pasteEvent);

    if (!handled || editor.textContent.trim().length === 0) {
      editor.textContent = text;
      try {
        editor.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "insertText",
            data: text,
            bubbles: true,
            cancelable: true,
          })
        );
      } catch (_) {}
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }

    await sleep(350);
  }

  function htmlToMarkdown(root) {
    function renderTable(tableEl) {
      const rows = Array.from(tableEl.querySelectorAll("tr"));
      if (rows.length === 0) return "";
      const parsed = rows.map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((cell) =>
          Array.from(cell.childNodes).map(walk).join("").replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()
        )
      );
      const maxCols = parsed.reduce((m, r) => Math.max(m, r.length), 0);
      if (maxCols === 0) return "";
      const norm = parsed.map((r) => {
        const padded = r.slice();
        while (padded.length < maxCols) padded.push("");
        return `| ${padded.join(" | ")} |`;
      });
      const sep = `| ${Array(maxCols).fill("---").join(" | ")} |`;
      if (norm.length === 1) return `\n${norm[0]}\n${sep}\n\n`;
      return `\n${norm[0]}\n${sep}\n${norm.slice(1).join("\n")}\n\n`;
    }

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return "";
      }

      const tag = node.tagName.toLowerCase();

      if (tag === "pre") {
        const codeEl = node.querySelector("code");
        const langClass = codeEl ? Array.from(codeEl.classList).find((c) => c.startsWith("language-")) : "";
        const lang = langClass ? langClass.replace("language-", "") : "";
        const codeText = (codeEl || node).textContent.replace(/\n$/, "");
        const longestFence = (codeText.match(/`+/g) || []).reduce((m, s) => Math.max(m, s.length), 0);
        const fence = "`".repeat(Math.max(3, longestFence + 1));
        return `\n${fence}${lang}\n${codeText}\n${fence}\n`;
      }

      if (tag === "code" && node.parentElement && node.parentElement.tagName.toLowerCase() !== "pre") {
        const text = node.textContent;
        const tickCount = (text.match(/`+/g) || []).reduce((m, s) => Math.max(m, s.length), 0) + 1;
        const ticks = "`".repeat(tickCount);
        const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
        return `${ticks}${pad}${text}${pad}${ticks}`;
      }

      if (tag === "hr") {
        return "\n---\n\n";
      }

      if (tag === "table") {
        return renderTable(node);
      }

      if (tag === "ol") {
        const start = Number.parseInt(node.getAttribute("start") || "1", 10) || 1;
        let idx = start;
        const items = Array.from(node.children)
          .filter((el) => el.tagName && el.tagName.toLowerCase() === "li")
          .map((li) => {
            const content = Array.from(li.childNodes).map(walk).join("").trim();
            return `${idx++}. ${content}`;
          });
        return `${items.join("\n")}\n\n`;
      }

      if (tag === "ul") {
        const items = Array.from(node.children)
          .filter((el) => el.tagName && el.tagName.toLowerCase() === "li")
          .map((li) => {
            const content = Array.from(li.childNodes).map(walk).join("").trim();
            return `- ${content}`;
          });
        return `${items.join("\n")}\n\n`;
      }

      const childrenText = Array.from(node.childNodes).map(walk).join("");

      switch (tag) {
        case "p":
          return `${childrenText}\n\n`;
        case "br":
          return "\n";
        case "strong":
        case "b":
          return `**${childrenText}**`;
        case "em":
        case "i":
          return `*${childrenText}*`;
        case "a": {
          const href = node.getAttribute("href") || "";
          if (!href || /^javascript:/i.test(href.trim())) return childrenText;
          const label = childrenText.trim() || href;
          return `[${label}](${href})`;
        }
        case "blockquote": {
          const lines = childrenText.trim().split("\n").map((line) => (line ? `> ${line}` : ">"));
          return `${lines.join("\n")}\n\n`;
        }
        case "h1":
          return `# ${childrenText}\n\n`;
        case "h2":
          return `## ${childrenText}\n\n`;
        case "h3":
          return `### ${childrenText}\n\n`;
        case "h4":
          return `#### ${childrenText}\n\n`;
        case "h5":
          return `##### ${childrenText}\n\n`;
        case "h6":
          return `###### ${childrenText}\n\n`;
        case "li":
          return `- ${childrenText.trim()}\n`;
        default:
          return childrenText;
      }
    }

    return walk(root).replace(/\n{3,}/g, "\n\n").trim();
  }

  async function waitForResponse(previousCount) {
    const timeoutMs = 280000;
    const startTime = Date.now();

    let targetEl = null;
    while (Date.now() - startTime < timeoutMs) {
      const responses = getResponseElements();
      if (responses.length > previousCount) {
        targetEl = responses[responses.length - 1];
        break;
      }
      await sleep(300);
    }

    if (!targetEl) {
      throw new Error("Gemini no generó una respuesta a tiempo.");
    }

    let lastLength = -1;
    let stableTicks = 0;

    while (Date.now() - startTime < timeoutMs) {
      await sleep(600);
      const currentText = targetEl.textContent || "";
      const generating = isGenerating();

      if (!generating && currentText.length > 0 && currentText.length === lastLength) {
        stableTicks += 1;
        if (stableTicks >= 3) {
          return htmlToMarkdown(targetEl);
        }
      } else {
        stableTicks = 0;
      }
      lastLength = currentText.length;
    }

    throw new Error("Se agotó el tiempo esperando que Gemini terminara de escribir.");
  }

  async function handlePromptExecution(prompt, newChat) {
    updateBadge("Bridge: procesando...", "#d97706");
    try {
      await startNewChatIfNeeded(newChat);

      const editor = getEditor();
      if (!editor) {
        throw new Error("No se encontró el cuadro de texto de Gemini. Asegúrate de haber iniciado sesión.");
      }

      const previousCount = getResponseElements().length;
      await insertPromptText(editor, prompt);

      const sendBtn = getSendButton();
      if (!sendBtn || sendBtn.disabled) {
        editor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
        );
      } else {
        sendBtn.click();
      }

      const markdownReply = await waitForResponse(previousCount);
      updateBadge("Bridge: conectado", "#16a34a");
      return { ok: true, text: markdownReply };
    } catch (err) {
      updateBadge("Bridge: error", "#dc2626");
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;

    if (message.type === "bridge_status") {
      updateBadge(
        message.connected ? "Bridge: conectado" : "Bridge: desconectado",
        message.connected ? "#16a34a" : "#6b7280"
      );
      return false;
    }

    if (message.type === "execute_prompt") {
      handlePromptExecution(message.prompt, message.new_chat)
        .then((result) => sendResponse(result))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : String(err),
          })
        );
      return true;
    }

    return false;
  });
})();
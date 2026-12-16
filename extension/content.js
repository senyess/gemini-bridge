(() => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // --- Indicador visual de estado en pantalla ---
  function createStatusBadge() {
    if (document.getElementById("gemini-bridge-badge")) return;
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
    badge.textContent = text;
    badge.style.backgroundColor = color;
  }

  // --- Puerto persistente para mantener activo background.js en Firefox MV3 ---
  let keepAlivePort = null;
  let heartbeatInterval = null;

  function initKeepAlivePort() {
    try {
      keepAlivePort = browser.runtime.connect({ name: "gemini-bridge-keepalive" });

      keepAlivePort.onMessage.addListener((msg) => {
        if (msg.type === "bridge_status") {
          updateBadge(
            msg.connected ? "Bridge: conectado" : "Bridge: desconectado",
            msg.connected ? "#16a34a" : "#6b7280"
          );
        }
      });

      keepAlivePort.onDisconnect.addListener(() => {
        clearInterval(heartbeatInterval);
        setTimeout(initKeepAlivePort, 1000);
      });

      keepAlivePort.postMessage({ type: "heartbeat" });
      clearInterval(heartbeatInterval);
      heartbeatInterval = setInterval(() => {
        if (keepAlivePort) {
          keepAlivePort.postMessage({ type: "heartbeat" });
        }
      }, 20000);
    } catch (_) {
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
    return Array.from(
      document.querySelectorAll("model-response message-content, .model-response-text, model-response .markdown")
    );
  }

  async function startNewChatIfNeeded(newChat) {
    if (!newChat) return;
    const existingResponses = getResponseElements();
    if (existingResponses.length === 0) return;

    const newChatBtn =
      document.querySelector('button[aria-label*="Nueva conversación"]') ||
      document.querySelector('button[aria-label*="New chat"]') ||
      document.querySelector('a[href*="/app"]');

    if (newChatBtn) {
      newChatBtn.click();
      await sleep(1000);
    }
  }

  async function insertPromptText(editor, text) {
    editor.focus();
    editor.textContent = "";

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
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }

    await sleep(300);
  }

  function htmlToMarkdown(root) {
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
        return `\n\`\`\`${lang}\n${codeText}\n\`\`\`\n`;
      }

      if (tag === "code" && node.parentElement && node.parentElement.tagName.toLowerCase() !== "pre") {
        return `\`${node.textContent}\``;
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
        case "h1":
          return `# ${childrenText}\n\n`;
        case "h2":
          return `## ${childrenText}\n\n`;
        case "h3":
          return `### ${childrenText}\n\n`;
        case "li":
          return `- ${childrenText.trim()}\n`;
        case "ul":
        case "ol":
          return `${childrenText}\n`;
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
        if (stableTicks >= 2) {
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
      return { ok: false, error: err.message };
    }
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message.type === "bridge_status") {
      updateBadge(
        message.connected ? "Bridge: conectado" : "Bridge: desconectado",
        message.connected ? "#16a34a" : "#6b7280"
      );
    }

    if (message.type === "execute_prompt") {
      return handlePromptExecution(message.prompt, message.new_chat);
    }
  });
})();
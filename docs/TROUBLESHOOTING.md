# Troubleshooting

## 1. Cline says it has no access to local files or tools

- Make sure Cline is in **Act** mode when you want it to edit files or run commands (**Plan** mode allows read-only inspection only).
- Check the proxy terminal output for `[REQ] ... tools_sent=True`.
- If `tools=[]`, verify in Cline settings (**OpenAI Compatible**) that your provider/model has tool calling enabled.
- If Gemini replies that it cannot access local files, start a **New Task (`+`)** in Cline so the tool relay instructions appear at the top of a clean chat.

## 2. Extension shows "Disconnected" (gray badge)

- Verify the proxy is running by opening `http://127.0.0.1:8765/health` in your browser.
- Click the `gemini-bridge` icon in your browser toolbar and check the **WebSocket URL** (default `ws://127.0.0.1:8765/ws`).
- If `GEMINI_BRIDGE_TOKEN` is configured on the server, paste the exact same token in the extension popup.
- Click **Reconnect** in the popup, then reload the `gemini.google.com` tab.

## 3. "Could not establish connection. Receiving end does not exist."

- You reloaded or installed the extension while `gemini.google.com` was already open. Simply **refresh (`F5` / `Cmd+R`)** the Gemini tab so `content.js` injects cleanly.

## 4. Multi-account tab jumped from `/u/1/` back to `/u/0/`

- Update to `v0.4.0+`. The extension preserves the `/u/N/` path when starting a new chat.
- Use the extension popup's **Target Gemini Tab** dropdown to pin a specific account tab.

## 5. Chrome / Edge / Brave service worker went to sleep

- Keep at least one `gemini.google.com` tab open; the content script sends a 20-second heartbeat and the extension registers a 30-second alarm watchdog.
- If a response times out on very long tasks, check the popup and click **Reconnect**.

## 6. Gemini changed its web UI and replies are empty or stuck

- Open DevTools (`F12`) on `gemini.google.com` and inspect the prompt box, send button, stop button, and model response element.
- Open a **DOM Selector Breakage** issue on GitHub with the updated HTML snippet (remove any private text first).

## 7. Large file edits or tool calls fail JSON validation

- Set `GEMINI_BRIDGE_DEBUG=1` before running `server/proxy.py` to see `[PARSE_ERR]` details and prompt lengths.
- Very long prompts can be truncated by the Gemini web input box; read smaller line ranges when working with large files.

# Contributing to gemini-bridge

Thank you for helping improve `gemini-bridge`! Because Google periodically updates the Gemini web UI DOM, selector fixes, cross-browser testing, and docs improvements are especially valuable.

## Local Setup

1. Create a virtual environment and install server dependencies (Python 3.9+):
   ```bash
   python3 -m venv .venv
   source .venv/bin/activate  # Windows: .venv\Scripts\activate
   pip install -r server/requirements.txt
   ```
2. Run the proxy:
   ```bash
   python server/proxy.py
   ```
3. Load the extension:
   - **Firefox:** `about:debugging#/runtime/this-firefox` -> *Load Temporary Add-on* -> select `extension/manifest.json`.
   - **Chrome / Edge / Brave / Arc / Opera / Vivaldi:** Run `python scripts/build_extensions.py`, unzip `dist/gemini-bridge-chromium.zip`, open `chrome://extensions` (or equivalent), enable *Developer mode*, and click *Load unpacked*.

## Checks Before Opening a PR

```bash
python3 -m py_compile server/proxy.py scripts/build_extensions.py tests/test_smoke.py
node --check extension/background.js
node --check extension/content.js
node --check extension/popup.js
python3 scripts/build_extensions.py
python3 -m unittest discover -s tests -v
```

Keep server code compatible with **Python 3.9+** (`from __future__ import annotations`, `Optional[...]` instead of `X | None` at runtime).

## Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/):
- `feat(extension): ...`
- `fix(dom): ...`
- `fix(server): ...`
- `docs: ...`
- `chore: ...`

## Reporting Broken Gemini Selectors

Use the **DOM Selector Breakage** issue template and include the browser name, Gemini UI language, and the updated HTML snippet from DevTools (strip any personal chat content).

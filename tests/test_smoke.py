from __future__ import annotations

import json
import os
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent


class GeminiBridgeSmokeTests(unittest.TestCase):
    def test_launchers_exist_and_are_valid(self) -> None:
        sh_script = ROOT_DIR / "scripts" / "start-bridge.sh"
        cmd_script = ROOT_DIR / "scripts" / "start-bridge.command"
        bat_script = ROOT_DIR / "scripts" / "start-bridge.bat"

        self.assertTrue(sh_script.is_file(), "Missing scripts/start-bridge.sh")
        self.assertTrue(cmd_script.is_file(), "Missing scripts/start-bridge.command")
        self.assertTrue(bat_script.is_file(), "Missing scripts/start-bridge.bat")

        if os.name != "nt":
            self.assertTrue(os.access(sh_script, os.X_OK), "start-bridge.sh should be executable")
            self.assertTrue(os.access(cmd_script, os.X_OK), "start-bridge.command should be executable")

        sh_content = sh_script.read_text(encoding="utf-8")
        self.assertIn("uvicorn proxy:app --host 127.0.0.1 --port 8765", sh_content)

        bat_content = bat_script.read_text(encoding="utf-8")
        self.assertIn("uvicorn proxy:app --host 127.0.0.1 --port 8765", bat_content)

    def test_build_extensions_and_zip_contents(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(ROOT_DIR / "scripts" / "build_extensions.py")],
            cwd=str(ROOT_DIR),
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"build_extensions failed: {proc.stdout} {proc.stderr}")

        for target in ("firefox", "chromium"):
            zip_path = ROOT_DIR / "dist" / f"gemini-bridge-{target}.zip"
            self.assertTrue(zip_path.is_file(), f"Missing {zip_path}")
            with zipfile.ZipFile(zip_path, "r") as zf:
                names = set(zf.namelist())
                self.assertIn("manifest.json", names)
                self.assertIn("icons/icon-128.png", names)
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
                self.assertEqual(manifest.get("manifest_version"), 3)
                self.assertTrue(manifest.get("version"))
                if target == "firefox":
                    self.assertIn("scripts", manifest.get("background", {}))
                else:
                    self.assertIn("service_worker", manifest.get("background", {}))


if __name__ == "__main__":
    unittest.main()

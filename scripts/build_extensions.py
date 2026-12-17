#!/usr/bin/env python3
"""Validate, generate icons if requested, and package gemini-bridge extensions.

Produces:
  - dist/gemini-bridge-firefox.zip   (MV3 with background.scripts + gecko settings)
  - dist/gemini-bridge-chromium.zip  (MV3 with background.service_worker)

Compatible with Python 3.9+ and uses only the standard library.
"""
from __future__ import annotations

import argparse
import ast
import json
import math
import struct
import sys
import zipfile
import zlib
from pathlib import Path
from typing import Any, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT_DIR / "extension"
DIST_DIR = ROOT_DIR / "dist"
ICONS_DIR = EXT_DIR / "icons"
PROXY_PATH = ROOT_DIR / "server" / "proxy.py"

ICON_SIZES = (16, 48, 128)
REQUIRED_MANIFEST_KEYS = (
    "manifest_version",
    "name",
    "version",
    "permissions",
    "host_permissions",
    "background",
    "content_scripts",
    "action",
    "icons",
)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _encode_rgba_png(width: int, height: int, pixels: bytes) -> bytes:
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(pixels[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"".join(
        (
            b"\x89PNG\r\n\x1a\n",
            _png_chunk(b"IHDR", ihdr),
            _png_chunk(b"IDAT", zlib.compress(bytes(raw), level=9)),
            _png_chunk(b"IEND", b""),
        )
    )


def _clamp01(value: float) -> float:
    return 0.0 if value < 0.0 else (1.0 if value > 1.0 else value)


def _rounded_rect_inside(nx: float, ny: float, half: float, radius: float) -> bool:
    dx = max(abs(nx - 0.5) - (half - radius), 0.0)
    dy = max(abs(ny - 0.5) - (half - radius), 0.0)
    return (dx * dx + dy * dy) <= (radius * radius)


def _star_inside(nx: float, ny: float) -> bool:
    # Crisp 4-point sparkle star centered at (0.5, 0.5)
    dx = abs(nx - 0.5)
    dy = abs(ny - 0.5)
    r = 0.29
    if dx >= r or dy >= r:
        return False
    # Superellipse exponent 0.58 yields curved Gemini-style star points
    return (dx / r) ** 0.58 + (dy / r) ** 0.58 <= 1.0


def _bridge_node_inside(nx: float, ny: float) -> bool:
    # Subtle horizontal bridge dots flanking the sparkle (representing local relay)
    for cx in (0.20, 0.80):
        if (nx - cx) ** 2 + (ny - 0.5) ** 2 <= 0.068 ** 2:
            return True
    if abs(ny - 0.5) <= 0.022 and 0.20 <= nx <= 0.80:
        return True
    return False


def render_icon_png(size: int) -> bytes:
    samples = 4 if size <= 48 else 2
    inv_s = 1.0 / (size * samples)
    pixels = bytearray(size * size * 4)
    sample_count = samples * samples

    for y in range(size):
        for x in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            for sy in range(samples):
                ny = (y * samples + sy + 0.5) * inv_s
                for sx in range(samples):
                    nx = (x * samples + sx + 0.5) * inv_s
                    if not _rounded_rect_inside(nx, ny, half=0.47, radius=0.14):
                        continue
                    t = _clamp01((nx + ny) * 0.5)
                    # Smooth blue (#2563EB) -> violet (#7C3AED) gradient
                    br = 37 + (124 - 37) * t
                    bg = 99 + (58 - 99) * t
                    bb = 235 + (237 - 235) * t

                    # Subtle top sheen highlight
                    sheen = max(0.0, 0.28 - ny) * 0.55
                    br = min(255.0, br + 255.0 * sheen * 0.35)
                    bg = min(255.0, bg + 255.0 * sheen * 0.35)
                    bb = min(255.0, bb + 255.0 * sheen * 0.25)

                    if _star_inside(nx, ny):
                        dist_center = math.hypot(nx - 0.5, ny - 0.5)
                        tint = _clamp01(dist_center / 0.26)
                        pr = 255.0
                        pg = 255.0 - 12.0 * tint
                        pb = 255.0
                    elif _bridge_node_inside(nx, ny):
                        pr, pg, pb = 224.0, 238.0, 255.0
                    else:
                        pr, pg, pb = br, bg, bb

                    r_acc += pr
                    g_acc += pg
                    b_acc += pb
                    a_acc += 255.0

            idx = (y * size + x) * 4
            if a_acc > 0.0:
                pixels[idx] = int(round(r_acc / a_acc * 255.0))
                pixels[idx + 1] = int(round(g_acc / a_acc * 255.0))
                pixels[idx + 2] = int(round(b_acc / a_acc * 255.0))
                pixels[idx + 3] = int(round(a_acc / sample_count))

    return _encode_rgba_png(size, size, bytes(pixels))


def ensure_icons(force: bool = False) -> list[Path]:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for size in ICON_SIZES:
        icon_path = ICONS_DIR / f"icon-{size}.png"
        if force or not icon_path.is_file():
            icon_path.write_bytes(render_icon_png(size))
            written.append(icon_path)
            print(f"[ICON] Generated {icon_path.relative_to(ROOT_DIR)}")
    return written


def _read_proxy_version(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "APP_VERSION":
                    if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                        return node.value.value
    return None


def _validate_relative_asset(rel_path: str, label: str, errors: list[str]) -> None:
    if not isinstance(rel_path, str) or not rel_path.strip():
        errors.append(f"Invalid empty asset path for {label}.")
        return
    full = EXT_DIR / rel_path
    if not full.is_file():
        errors.append(f"Missing asset for {label}: extension/{rel_path}")


def validate_manifest(manifest: dict[str, Any], target: str, proxy_version: Optional[str]) -> list[str]:
    errors: list[str] = []

    for key in REQUIRED_MANIFEST_KEYS:
        if key not in manifest:
            errors.append(f"[{target}] Missing required key '{key}'.")

    if manifest.get("manifest_version") != 3:
        errors.append(f"[{target}] manifest_version must be 3.")

    version = manifest.get("version")
    if not isinstance(version, str) or not version.strip():
        errors.append(f"[{target}] version must be a non-empty string.")
    elif proxy_version and version != proxy_version:
        errors.append(
            f"[{target}] Version mismatch: manifest={version} != server/proxy.py={proxy_version}"
        )

    icons = manifest.get("icons")
    if isinstance(icons, dict):
        for size, rel in icons.items():
            _validate_relative_asset(rel, f"{target}.icons[{size}]", errors)

    action = manifest.get("action")
    if isinstance(action, dict):
        popup = action.get("default_popup")
        if popup:
            _validate_relative_asset(popup, f"{target}.action.default_popup", errors)
        default_icon = action.get("default_icon")
        if isinstance(default_icon, dict):
            for size, rel in default_icon.items():
                _validate_relative_asset(rel, f"{target}.action.default_icon[{size}]", errors)

    background = manifest.get("background")
    if isinstance(background, dict):
        if target == "firefox":
            scripts = background.get("scripts")
            if not isinstance(scripts, list) or not scripts:
                errors.append("[firefox] background.scripts must be a non-empty list.")
            else:
                for rel in scripts:
                    _validate_relative_asset(rel, "firefox.background.scripts", errors)
            gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
            if not gecko.get("id"):
                errors.append("[firefox] browser_specific_settings.gecko.id is required.")
        elif target == "chromium":
            sw = background.get("service_worker")
            if not isinstance(sw, str) or not sw:
                errors.append("[chromium] background.service_worker is required.")
            else:
                _validate_relative_asset(sw, "chromium.background.service_worker", errors)
            if "browser_specific_settings" in manifest:
                errors.append("[chromium] browser_specific_settings should be removed.")
            if "scripts" in background:
                errors.append("[chromium] background.scripts should not be present.")

    content_scripts = manifest.get("content_scripts")
    if isinstance(content_scripts, list):
        for i, entry in enumerate(content_scripts):
            if not isinstance(entry, dict):
                continue
            for rel in entry.get("js", []):
                _validate_relative_asset(rel, f"{target}.content_scripts[{i}].js", errors)
            for rel in entry.get("css", []):
                _validate_relative_asset(rel, f"{target}.content_scripts[{i}].css", errors)

    return errors


def build_target_manifest(base: dict[str, Any], target: str) -> dict[str, Any]:
    manifest = json.loads(json.dumps(base))
    if target == "firefox":
        return manifest
    if target == "chromium":
        manifest.pop("browser_specific_settings", None)
        bg = manifest.get("background", {})
        scripts = bg.get("scripts", [])
        service_worker = scripts[0] if isinstance(scripts, list) and scripts else "background.js"
        manifest["background"] = {"service_worker": service_worker}
        return manifest
    raise ValueError(f"Unsupported target: {target}")


def collect_extension_files() -> list[Path]:
    files: list[Path] = []
    for path in sorted(EXT_DIR.rglob("*")):
        if not path.is_file():
            continue
        if any(part.startswith(".") for part in path.relative_to(EXT_DIR).parts):
            continue
        if path.name == "manifest.json":
            continue
        files.append(path)
    return files


def write_zip(target: str, manifest: dict[str, Any], files: list[Path]) -> Path:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_path = DIST_DIR / f"gemini-bridge-{target}.zip"
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    fixed_dt = (2026, 1, 1, 0, 0, 0)

    with zipfile.ZipFile(out_path, mode="w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        manifest_info = zipfile.ZipInfo("manifest.json", date_time=fixed_dt)
        manifest_info.compress_type = zipfile.ZIP_DEFLATED
        manifest_info.external_attr = 0o644 << 16
        zf.writestr(manifest_info, manifest_bytes)

        for file_path in files:
            arcname = file_path.relative_to(EXT_DIR).as_posix()
            info = zipfile.ZipInfo(arcname, date_time=fixed_dt)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, file_path.read_bytes())

    return out_path


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Validate and package gemini-bridge extensions.")
    parser.add_argument(
        "--regen-icons",
        action="store_true",
        help="Regenerate extension/icons/icon-{16,48,128}.png even if they already exist.",
    )
    parser.add_argument(
        "--no-pack",
        action="store_true",
        help="Validate manifests and assets without writing dist/*.zip archives.",
    )
    args = parser.parse_args(argv)

    manifest_path = EXT_DIR / "manifest.json"
    if not manifest_path.is_file():
        print(f"[ERROR] Missing {manifest_path}", file=sys.stderr)
        return 1

    ensure_icons(force=args.regen_icons)

    base_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    proxy_version = _read_proxy_version(PROXY_PATH)
    files = collect_extension_files()

    all_errors: list[str] = []
    built_manifests: dict[str, dict[str, Any]] = {}
    for target in ("firefox", "chromium"):
        target_manifest = build_target_manifest(base_manifest, target)
        built_manifests[target] = target_manifest
        all_errors.extend(validate_manifest(target_manifest, target, proxy_version))

    if all_errors:
        for err in all_errors:
            print(f"[ERROR] {err}", file=sys.stderr)
        return 1

    version = base_manifest["version"]
    print(f"[OK] Manifests valid for Firefox & Chromium (v{version}, {len(files)} asset files)")

    if args.no_pack:
        return 0

    for target in ("firefox", "chromium"):
        out_path = write_zip(target, built_manifests[target], files)
        size_kb = out_path.stat().st_size / 1024.0
        print(f"[BUILD] {out_path.relative_to(ROOT_DIR)} ({size_kb:.1f} KB)")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

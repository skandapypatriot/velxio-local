#!/usr/bin/env python3
"""Build runtime/toolchains/toolchains.zip for the single-file executable.

Velxio Local is PlatformIO-first. The archive contains a PlatformIO core
directory (``platformio/``) with these platforms pre-installed for the host
system:

    atmelavr      Arduino Uno / Nano / Mega (framework-arduino-avr)
    espressif32   ESP32 / ESP32-S3 / ESP32-C3 (framework-arduinoespressif32)
    raspberrypi   Raspberry Pi Pico / Pico W (framework-arduino-pico)

Every compiler, upload tool, framework and PlatformIO's own SCons build tool
is inside the archive, so the executable compiles offline after the one-time
extraction. PlatformIO Core itself (the Python package) is bundled by
PyInstaller from ``backend/requirements.txt``.

Usage:
    python packaging/build_toolchains.py [--out runtime/toolchains/toolchains.zip]
                                         [--platforms atmelavr,espressif32,raspberrypi]
                                         [--keep-work]

Run it with a Python that has ``platformio`` installed (``pip install -r
backend/requirements.txt``). It needs network access and about 10 GB of free
disk space for all three platforms. ``packaging/velxio.spec`` bundles the zip
and ``backend/app/local/toolchains.py`` extracts it on first run.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "runtime" / "toolchains" / "toolchains.zip"
DEFAULT_PLATFORMS = ["atmelavr", "espressif32", "raspberrypi"]
#: One tiny project per board family. Building them makes PlatformIO download
#: the framework packages that ``pio pkg install -p`` alone does not fetch.
WARM_BUILDS: dict[str, list[tuple[str, str]]] = {
    "atmelavr": [("atmelavr", "uno")],
    "espressif32": [
        ("espressif32", "esp32dev"),
        ("espressif32", "esp32-s3-devkitc-1"),
        ("espressif32", "esp32-c3-devkitm-1"),
    ],
    "raspberrypi": [("raspberrypi", "pico")],
}
#: Debuggers and download caches are not needed to compile.
TRIM_PACKAGE_PATTERNS = (
    "gdb",
    "tool-openocd",
    "tool-mklittlefs",
    "tool-mkspiffs",
)
BLINK = """#include <Arduino.h>
void setup() { pinMode(LED_BUILTIN, OUTPUT); }
void loop() { digitalWrite(LED_BUILTIN, HIGH); delay(200); digitalWrite(LED_BUILTIN, LOW); delay(200); }
"""


def _exe(name: str) -> str:
    return name + (".exe" if os.name == "nt" else "")


def _run(cmd: list[str], env: dict[str, str], *, label: str, cwd: Path | None = None) -> str:
    print(f"[toolchains] {label}: {' '.join(cmd)}", flush=True)
    proc = subprocess.run(
        cmd,
        env=env,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
    )
    tail = "\n".join((proc.stdout or "").splitlines()[-12:])
    if tail:
        print(tail, flush=True)
    if proc.returncode != 0:
        raise SystemExit(f"[toolchains] {label} failed with exit code {proc.returncode}")
    return proc.stdout or ""


def _pio_version(env: dict[str, str]) -> str:
    try:
        out = subprocess.run(
            [sys.executable, "-m", "platformio", "--version"],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        text = (out.stdout or out.stderr or "").strip()
        for token in text.replace(",", " ").split():
            if token[:1].isdigit():
                return token
        return text
    except Exception:
        return ""


def _warm_build(platform_name: str, board: str, work: Path, env: dict[str, str]) -> None:
    sample = work / f"sample-{board}"
    if sample.exists():
        shutil.rmtree(sample, ignore_errors=True)
    (sample / "src").mkdir(parents=True)
    (sample / "platformio.ini").write_text(
        f"[env:{board}]\nplatform = {platform_name}\nboard = {board}\nframework = arduino\n",
        encoding="utf-8",
    )
    (sample / "src" / "main.cpp").write_text(BLINK, encoding="utf-8")
    # ESP32-C3 has no LED_BUILTIN in every core version; use pin 2 when needed.
    if "esp32" in board:
        (sample / "src" / "main.cpp").write_text(
            "#include <Arduino.h>\nvoid setup() { pinMode(2, OUTPUT); }\n"
            "void loop() { digitalWrite(2, HIGH); delay(200); digitalWrite(2, LOW); delay(200); }\n",
            encoding="utf-8",
        )
    _run(
        [sys.executable, "-m", "platformio", "run", "-d", str(sample), "-e", board],
        env,
        label=f"warm build {platform_name}/{board}",
    )


def _trim(core: Path) -> None:
    packages = core / "packages"
    if packages.is_dir():
        for pkg in list(packages.iterdir()):
            name = pkg.name.lower()
            if any(p in name for p in TRIM_PACKAGE_PATTERNS):
                print(f"[toolchains] trimming unused package {pkg.name}")
                shutil.rmtree(pkg, ignore_errors=True)
    # Download cache and PlatformIO state are not needed at runtime.
    for name in (".cache", "appstate.json"):
        path = core / name
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        elif path.is_file():
            path.unlink(missing_ok=True)


def _installed_platforms(core: Path) -> list[str]:
    pdir = core / "platforms"
    if not pdir.is_dir():
        return []
    return sorted(p.name for p in pdir.iterdir() if p.is_dir())


def _find_7zip() -> str | None:
    for candidate in (
        shutil.which("7z"),
        shutil.which("7zz"),
        r"C:\Program Files\7-Zip\7z.exe",
        r"C:\Program Files (x86)\7-Zip\7z.exe",
    ):
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def _zip_with_7zip(sevenzip: str, out_zip: Path, src_dir: Path) -> None:
    print(f"[toolchains] zipping payload with 7-Zip: {out_zip}")
    proc = subprocess.run(
        [sevenzip, "a", "-tzip", "-mx=5", "-mmt=on", "-bso0", "-bsp0", str(out_zip), "*"],
        cwd=src_dir,
    )
    if proc.returncode != 0:
        raise SystemExit(f"[toolchains] 7-Zip failed with exit code {proc.returncode}")


def _zip_with_python(out_zip: Path, src_dir: Path) -> None:
    print(f"[toolchains] zipping payload with Python zipfile: {out_zip}")
    total = sum(p.stat().st_size for p in src_dir.rglob("*") if p.is_file())
    done = 0
    last_report = 0
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in sorted(src_dir.rglob("*")):
            if not path.is_file():
                continue
            zf.write(path, path.relative_to(src_dir).as_posix())
            done += path.stat().st_size
            pct = int(done * 100 / total) if total else 0
            if pct >= last_report + 10:
                last_report = pct - pct % 10
                print(f"[toolchains]   {last_report}% ({done // (1024 * 1024)} MB / {total // (1024 * 1024)} MB)", flush=True)


def build(out_zip: Path, platforms: list[str], *, keep_work: bool = False) -> Path:
    out_zip = out_zip.resolve()
    work_root = out_zip.parent.parent.parent / "build" / "toolchains"
    if work_root.exists():
        shutil.rmtree(work_root, ignore_errors=True)
    stage = work_root / "stage"
    stage.mkdir(parents=True)
    core = stage / "platformio"
    core.mkdir(parents=True)

    env = os.environ.copy()
    env["PLATFORMIO_CORE_DIR"] = str(core)
    env["PLATFORMIO_NO_ANSI"] = "1"
    env["PLATFORMIO_SETTING_CHECK_PLATFORMIO_INTERVAL"] = "999999"
    env["PLATFORMIO_SETTING_ENABLE_TELEMETRY"] = "No"
    env["PLATFORMIO_SETTING_ENABLE_UPDATE_CHECK"] = "No"

    version = _pio_version(env)
    if not version:
        raise SystemExit(
            "[toolchains] PlatformIO Core is not available. Run "
            "`pip install -r backend/requirements.txt` first."
        )
    print(f"[toolchains] PlatformIO Core {version}; platforms: {', '.join(platforms)}", flush=True)

    for platform_name in platforms:
        _run(
            [sys.executable, "-m", "platformio", "pkg", "install", "-g", "-p", platform_name],
            env,
            label=f"install platform {platform_name}",
        )
    for platform_name in platforms:
        for plat, board in WARM_BUILDS.get(platform_name, []):
            _warm_build(plat, board, work_root, env)

    _trim(core)
    installed = _installed_platforms(core)
    manifest = {
        "version": 2,
        "pio": version,
        "platforms": installed,
        "boards": [b for p in installed for _, b in WARM_BUILDS.get(p, [])],
        "cores": [],
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "host": {
            "system": platform.system(),
            "machine": platform.machine(),
            "python": platform.python_version(),
        },
    }
    (stage / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    out_zip.parent.mkdir(parents=True, exist_ok=True)
    if out_zip.exists():
        out_zip.unlink()
    sevenzip = _find_7zip()
    if sevenzip:
        _zip_with_7zip(sevenzip, out_zip, stage)
    else:
        _zip_with_python(out_zip, stage)
    size_mb = out_zip.stat().st_size / (1024 * 1024)
    print(f"[toolchains] wrote {out_zip} ({size_mb:.1f} MB), platforms: {', '.join(installed)}")
    if not keep_work:
        shutil.rmtree(work_root, ignore_errors=True)
    return out_zip


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the bundled PlatformIO toolchains archive")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Output zip path")
    parser.add_argument(
        "--platforms",
        default=",".join(DEFAULT_PLATFORMS),
        help="Comma-separated PlatformIO platforms (default: atmelavr,espressif32,raspberrypi)",
    )
    parser.add_argument("--keep-work", action="store_true", help="Keep the staging folder")
    args = parser.parse_args(argv)
    platforms = [p.strip() for p in args.platforms.split(",") if p.strip()]
    unknown = [p for p in platforms if p not in WARM_BUILDS]
    if unknown:
        parser.error(f"unknown platforms: {', '.join(unknown)} (known: {', '.join(WARM_BUILDS)})")
    build(Path(args.out), platforms, keep_work=args.keep_work)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

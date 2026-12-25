"""PlatformIO-first compile backend for Velxio Local.

Velxio Local can import an existing PlatformIO project (``platformio.ini``,
``src/``, ``lib/``, ``include/``), compile it with PlatformIO Core, and load the
resulting firmware in the browser simulator.

Compiler resolution order (``find_pio``):

1. ``VELXIO_PIO_BIN`` (explicit path).
2. A ``pio`` / ``platformio`` already installed on the machine (PATH, or the
   standard ``~/.platformio/penv`` virtual environment). When the user has
   PlatformIO installed, its own platforms, packages and ``.pio/build`` cache
   are used, so an already built project is reused.
3. The PlatformIO Core bundled in the executable, with the bundled platforms
   (``atmelavr``, ``espressif32``, ``raspberrypi``) and a private
   ``PLATFORMIO_CORE_DIR`` under the Velxio data folder.

A project linked to a folder on disk is compiled in place (``pio run -d``).
Edits made in VS Code are therefore picked up by the next Run in the browser.
When the firmware file is newer than every source file, the build is skipped
and the existing ``.pio/build/<env>`` output is returned.

Limitations are listed in ``LIMITATIONS`` and returned by ``import_project``.
"""
from __future__ import annotations

import base64
import configparser
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Optional

from app.local import paths

EXE_EXT = ".exe" if sys.platform == "win32" else ""
PIO_BIN_ENV = "VELXIO_PIO_BIN"
#: Extra index of boards Velxio can simulate. ``bootloader_offset`` is the
#: flash offset of ``bootloader.bin`` for the ESP32 merge step (0x1000 for
#: classic ESP32, 0x0 for C3/S3), ``chip`` selects the flash layout.
BOARDS: dict[str, dict[str, Any]] = {
    # Arduino AVR
    "uno": {"kind": "arduino-uno", "fqbn": "arduino:avr:uno", "platform": "atmelavr", "family": "avr"},
    "nanoatmega328": {"kind": "arduino-nano", "fqbn": "arduino:avr:nano:cpu=atmega328", "platform": "atmelavr", "family": "avr"},
    "nanoatmega328new": {"kind": "arduino-nano", "fqbn": "arduino:avr:nano:cpu=atmega328new", "platform": "atmelavr", "family": "avr"},
    "megaatmega2560": {"kind": "arduino-mega", "fqbn": "arduino:avr:mega", "platform": "atmelavr", "family": "avr"},
    # RP2040
    "pico": {"kind": "raspberry-pi-pico", "fqbn": "rp2040:rp2040:rpipico", "platform": "raspberrypi", "family": "rp2040"},
    "pico_w": {"kind": "pi-pico-w", "fqbn": "rp2040:rp2040:rpipicow", "platform": "raspberrypi", "family": "rp2040"},
    # ESP32 family
    "esp32dev": {"kind": "esp32", "fqbn": "esp32:esp32:esp32", "platform": "espressif32", "family": "esp32", "chip": "esp32", "bootloader_offset": 0x1000},
    "esp32doit-devkit-v1": {"kind": "esp32", "fqbn": "esp32:esp32:esp32", "platform": "espressif32", "family": "esp32", "chip": "esp32", "bootloader_offset": 0x1000},
    "lolin32": {"kind": "wemos-lolin32-lite", "fqbn": "esp32:esp32:lolin32-lite", "platform": "espressif32", "family": "esp32", "chip": "esp32", "bootloader_offset": 0x1000},
    "esp32cam": {"kind": "esp32-cam", "fqbn": "esp32:esp32:esp32cam", "platform": "espressif32", "family": "esp32", "chip": "esp32", "bootloader_offset": 0x1000},
    "esp32-s3-devkitc-1": {"kind": "esp32-s3", "fqbn": "esp32:esp32:esp32s3", "platform": "espressif32", "family": "esp32", "chip": "esp32s3", "bootloader_offset": 0x0},
    "esp32-c3-devkitm-1": {"kind": "esp32-c3", "fqbn": "esp32:esp32:esp32c3", "platform": "espressif32", "family": "esp32", "chip": "esp32c3", "bootloader_offset": 0x0},
    "arduino_nano_esp32": {"kind": "arduino-nano-esp32", "fqbn": "esp32:esp32:nano_nora", "platform": "espressif32", "family": "esp32", "chip": "esp32s3", "bootloader_offset": 0x0},
    "seeed_xiao_esp32s3": {"kind": "xiao-esp32-s3", "fqbn": "esp32:esp32:XIAO_ESP32S3", "platform": "espressif32", "family": "esp32", "chip": "esp32s3", "bootloader_offset": 0x0},
    "seeed_xiao_esp32c3": {"kind": "xiao-esp32-c3", "fqbn": "esp32:esp32:XIAO_ESP32C3", "platform": "espressif32", "family": "esp32", "chip": "esp32c3", "bootloader_offset": 0x0},
}

#: Board kind used by Velxio for each PlatformIO environment platform.
FQBN_TO_PIO: dict[str, str] = {
    "arduino:avr:uno": "uno",
    "arduino:avr:nano": "nanoatmega328",
    "arduino:avr:nano:cpu=atmega328": "nanoatmega328",
    "arduino:avr:nano:cpu=atmega328new": "nanoatmega328new",
    "arduino:avr:mega": "megaatmega2560",
    "rp2040:rp2040:rpipico": "pico",
    "rp2040:rp2040:rpipicow": "pico_w",
    "esp32:esp32:esp32": "esp32dev",
    "esp32:esp32:lolin32-lite": "lolin32",
    "esp32:esp32:esp32cam": "esp32cam",
    "esp32:esp32:esp32s3": "esp32-s3-devkitc-1",
    "esp32:esp32:esp32c3": "esp32-c3-devkitm-1",
    "esp32:esp32:nano_nora": "arduino_nano_esp32",
    "esp32:esp32:XIAO_ESP32S3": "seeed_xiao_esp32s3",
    "esp32:esp32:XIAO_ESP32C3": "seeed_xiao_esp32c3",
}

SUPPORTED_PLATFORMS = ("atmelavr", "espressif32", "raspberrypi")
SKIP_DIRS = {".pio", ".git", ".hg", ".svn", "node_modules", ".vscode", ".idea", "__pycache__"}
MAX_FILE_BYTES = 512 * 1024

LIMITATIONS = [
    "Only the Arduino framework (framework = arduino) is compiled. PlatformIO "
    "projects with framework = espidf, zephyr, mbed or a bare-metal framework "
    "are imported but cannot be built by Velxio.",
    "Only these platforms have bundled toolchains: atmelavr (AVR boards), "
    "espressif32 (ESP32, ESP32-S3, ESP32-C3) and raspberrypi (Pico / Pico W). "
    "STM32, nRF, Teensy, RP2350 and other platforms need a system PlatformIO "
    "installation with that platform already installed.",
    "Only one environment (board) of a multi-environment platformio.ini is "
    "built and simulated at a time. Use default_envs or select an env.",
    "lib_deps libraries are fetched by PlatformIO only when it can reach the "
    "PlatformIO registry (or they are already in the PlatformIO cache). Local "
    "libraries in lib/ work offline.",
    "PlatformIO build options are kept: build_flags, lib_deps, src_dir, lib_dir "
    "and include_dir work when compiling in the project folder. Custom "
    "extra_scripts, board JSONs in boards/ and upload/monitor options are not "
    "used by the simulator.",
    "ESP-IDF projects (framework = espidf) and pure C ESP-IDF projects are not "
    "part of the bundle. The ESP-IDF compiler stack (IDF_PATH) is still external.",
    "The simulator is not hardware. Boards without an emulator adapter (STM32, "
    "Raspberry Pi Linux) still need their QEMU adapter files; wiring, timing and "
    "peripherals depend on the Velxio emulator, not on PlatformIO.",
    "RP2040 simulator builds get -DSerial=Serial1 (Serial prints to the serial "
    "monitor on UART0). Hardware builds (Flash dialog) do not. RP2040 PIO state "
    "machines are only partly emulated.",
    "ESP32 Arduino simulator builds get -DARDUINO_ESP32_LCGAMBOA=1 and "
    "-DBitOrder=uint8_t. WiFi SSID rewriting for the simulated access points is "
    "done by the ESP-IDF compiler only; a PlatformIO build uses the SSIDs written "
    "in the source.",
    "SPIFFS / LittleFS data folders and OTA/upload targets in platformio.ini are "
    "not built into the simulated flash.",
]

_locks_guard = threading.Lock()
_dir_locks: dict[str, threading.Lock] = {}


def _lock_for(directory: Path) -> threading.Lock:
    key = str(directory.resolve()).lower()
    with _locks_guard:
        lock = _dir_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _dir_locks[key] = lock
        return lock


# ── PlatformIO discovery ─────────────────────────────────────────────────────
def _user_core_dir() -> Path:
    explicit = os.environ.get("PLATFORMIO_CORE_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return Path.home() / ".platformio"


def bundled_core_dir() -> Optional[Path]:
    """Extracted bundled PlatformIO core directory, when usable."""
    try:
        from app.local import toolchains

        core = toolchains.install_dir() / "platformio"
    except Exception:
        return None
    if (core / "platforms").is_dir():
        return core
    return None


def _platformio_importable() -> bool:
    try:
        return importlib.util.find_spec("platformio") is not None
    except Exception:
        return False


def _system_pio_candidates() -> list[Path]:
    candidates: list[Path] = []
    explicit = os.environ.get(PIO_BIN_ENV, "").strip()
    if explicit:
        p = Path(explicit).expanduser()
        candidates.append(p)
        if p.is_dir():
            candidates.append(p / f"pio{EXE_EXT}")
    for name in ("pio", "platformio"):
        found = shutil.which(name)
        if found:
            candidates.append(Path(found))
    home = Path.home() / ".platformio" / "penv"
    candidates += [home / "bin" / "pio", home / "Scripts" / f"pio{EXE_EXT}"]
    return candidates


def _installed_platforms(core_dir: Optional[Path]) -> list[str]:
    if core_dir is None:
        return []
    pdir = core_dir / "platforms"
    if not pdir.is_dir():
        return []
    return sorted(p.name for p in pdir.iterdir() if p.is_dir())


def find_pio() -> dict[str, Any]:
    """Locate a usable PlatformIO Core.

    Returns a dict with ``available``, ``source`` ('system' | 'bundled'),
    ``path`` (executable for system), ``core_dir`` and ``platforms``.
    A bare ``platformio`` Python package without platforms is not considered
    usable: it cannot compile anything offline.
    """
    explicit = os.environ.get(PIO_BIN_ENV, "").strip()
    # The packaged executable ships PlatformIO Core and its platforms: use
    # them rather than a pio the host happens to have on PATH (an explicit
    # VELXIO_PIO_BIN still wins). The runner's pip-installed pio.exe is the
    # same package, but only the bundled core is guaranteed to carry the
    # platforms offline.
    if getattr(sys, "frozen", False) and not explicit:
        core = bundled_core_dir()
        if core is not None and _platformio_importable():
            return {
                "available": True,
                "source": "bundled",
                "path": None,
                "core_dir": str(core),
                "platforms": _installed_platforms(core),
            }
    for candidate in _system_pio_candidates():
        if not candidate or not candidate.is_file():
            continue
        if os.name != "nt" and not candidate.name.lower().endswith(".exe") and not os.access(candidate, os.X_OK):
            continue
        core = _user_core_dir()
        # An explicit path or PATH pio counts even before its first platform is
        # installed (PlatformIO can install the platform on demand).
        if explicit and str(candidate) == str(Path(explicit).expanduser()):
            pass
        return {
            "available": True,
            "source": "system",
            "path": str(candidate),
            "core_dir": str(core),
            "platforms": _installed_platforms(core),
        }
    core = bundled_core_dir()
    if core is not None and _platformio_importable():
        return {
            "available": True,
            "source": "bundled",
            "path": None,
            "core_dir": str(core),
            "platforms": _installed_platforms(core),
        }
    return {
        "available": False,
        "source": None,
        "path": None,
        "core_dir": None,
        "platforms": [],
    }


def status() -> dict[str, Any]:
    info = dict(find_pio())
    info.update(
        {
            "bundled_core_dir": str(bundled_core_dir()) if bundled_core_dir() else None,
            "bundled_platforms": _installed_platforms(bundled_core_dir()),
            "supported_platforms": list(SUPPORTED_PLATFORMS),
            "boards": {k: v["kind"] for k, v in BOARDS.items()},
        }
    )
    return info


def _pio_command(info: dict[str, Any], args: list[str]) -> list[str]:
    if info.get("source") == "bundled":
        if getattr(sys, "frozen", False):
            return [sys.executable, "_pio", *args]
        return [sys.executable, "-m", "platformio", *args]
    return [info["path"], *args]


def _build_env(
    info: dict[str, Any],
    *,
    for_hardware: bool = False,
    family: str | None = None,
) -> dict[str, str]:
    env = dict(os.environ)
    env["PLATFORMIO_NO_ANSI"] = "1"
    env["PLATFORMIO_SETTING_CHECK_PLATFORMIO_INTERVAL"] = "999999"
    env["PLATFORMIO_SETTING_ENABLE_TELEMETRY"] = "No"
    env["PLATFORMIO_SETTING_ENABLE_UPDATE_CHECK"] = "No"
    if info.get("source") == "bundled":
        env["PLATFORMIO_CORE_DIR"] = str(info["core_dir"])
        # The bundled PlatformIO runs its SCons step with the Python it runs
        # under. In the frozen executable that is velxio.exe itself, which
        # runs a .py script given as its first argument (see app.local.cli).
        if getattr(sys, "frozen", False):
            env["PYTHONEXEPATH"] = sys.executable
        env.pop("PYTHONPATH", None)
    flags: list[str] = []
    if family == "rp2040" and not for_hardware:
        # Mirrors arduino_cli._redirects_serial: the emulator's serial monitor
        # reads UART0 (Serial1), so Serial must print there.
        flags.append("-DSerial=Serial1")
    if family == "esp32" and not for_hardware:
        # Required by the Velxio ESP32 emulator (see arduino_cli.py).
        flags += ["-DARDUINO_ESP32_LCGAMBOA=1", "-DBitOrder=uint8_t"]
    if flags:
        existing = env.get("PLATFORMIO_BUILD_FLAGS", "").strip()
        env["PLATFORMIO_BUILD_FLAGS"] = " ".join([existing, *flags]).strip()
    return env


def _run_pio(
    info: dict[str, Any],
    args: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    timeout: int = 1200,
) -> dict[str, Any]:
    cmd = _pio_command(info, args)
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
        )
        return {
            "returncode": proc.returncode,
            "stdout": proc.stdout or "",
            "stderr": proc.stderr or "",
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "returncode": 124,
            "stdout": (exc.stdout or "") if isinstance(exc.stdout, str) else "",
            "stderr": f"PlatformIO build timed out after {timeout} seconds",
        }
    except OSError as exc:
        return {"returncode": 127, "stdout": "", "stderr": f"Could not start PlatformIO: {exc}"}


# ── platformio.ini parsing ───────────────────────────────────────────────────
_ENV_REF_RE = re.compile(r"\$\{env\.([A-Za-z0-9_.\-]+)\.([A-Za-z0-9_]+)\}")
_THIS_REF_RE = re.compile(r"\$\{this\.([A-Za-z0-9_]+)\}")
_SYSENV_RE = re.compile(r"\$\{sysenv\.([A-Za-z0-9_]+)\}")


def _strip_inline_comment(value: str) -> str:
    # PlatformIO uses ';' for inline comments (a '#' only starts a full-line
    # comment). Keep URLs such as https://... intact.
    out = []
    for ch in value:
        if ch == ";":
            break
        out.append(ch)
    return "".join(out).strip()


def _split_list(value: str) -> list[str]:
    items: list[str] = []
    for raw in re.split(r"[\n,]+", value or ""):
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        items.append(line)
    return items


def parse_platformio_ini(text: str) -> dict[str, Any]:
    """Parse a platformio.ini into env dicts.

    Handles [platformio], [env] defaults, [env:name] sections, extends chains
    and ${env.x.option} / ${this.option} / ${sysenv.X} interpolation.
    """
    parser = configparser.ConfigParser(interpolation=None, strict=False, delimiters=("=",))
    parser.optionxform = lambda option: option.strip().lower()  # type: ignore[assignment]
    try:
        parser.read_string(text)
    except configparser.Error as exc:
        raise ValueError(f"platformio.ini is not valid: {exc}") from exc

    raw: dict[str, dict[str, str]] = {
        section: {k: (v or "").strip() for k, v in parser.items(section)}
        for section in parser.sections()
    }
    base = raw.get("env", {})
    env_names = [s[4:] for s in raw if s.startswith("env:") and s[4:]]
    platformio = raw.get("platformio", {})
    default_envs = _split_list(platformio.get("default_envs", "")) or env_names[:1]

    def resolve(name: str, stack: tuple[str, ...] = ()) -> dict[str, str]:
        if name in stack:
            return {}
        merged: dict[str, str] = dict(base)
        section = raw.get(f"env:{name}", {})
        for parent in _split_list(section.get("extends", "")):
            parent_name = parent[4:] if parent.startswith("env:") else parent
            if f"env:{parent_name}" in raw:
                merged.update(resolve(parent_name, (*stack, name)))
        merged.update(section)
        merged["__name__"] = name
        return merged

    envs: dict[str, dict[str, Any]] = {}
    for name in env_names:
        values = resolve(name)
        # Interpolate in a fixed-point loop (chains of ${env.x.y} references).
        for _ in range(6):
            changed = False
            for key, value in list(values.items()):
                if not isinstance(value, str) or "${" not in value:
                    continue
                new = _ENV_REF_RE.sub(
                    lambda m: str(resolve(m.group(1)).get(m.group(2).lower(), m.group(0))),
                    value,
                )
                new = _THIS_REF_RE.sub(lambda m: str(values.get(m.group(1).lower(), m.group(0))), new)
                new = _SYSENV_RE.sub(lambda m: os.environ.get(m.group(1), m.group(0)), new)
                if new != value:
                    values[key] = new
                    changed = True
            if not changed:
                break

        platform_raw = _strip_inline_comment(str(values.get("platform", "")))
        platform = platform_raw.split("@")[0].split("/")[-1].strip().lower()
        board = _strip_inline_comment(str(values.get("board", ""))).lower()
        framework = _strip_inline_comment(str(values.get("framework", "arduino"))).lower()
        if "," in framework:
            framework = framework.split(",")[0].strip()
        info = BOARDS.get(board)
        env: dict[str, Any] = {
            "name": name,
            "platform": platform,
            "platform_raw": platform_raw,
            "board": board,
            "framework": framework,
            "lib_deps": _split_list(str(values.get("lib_deps", ""))),
            "build_flags": _split_list(str(values.get("build_flags", ""))),
            "src_dir": _strip_inline_comment(str(values.get("src_dir", "src"))) or "src",
            "lib_dir": _strip_inline_comment(str(values.get("lib_dir", "lib"))) or "lib",
            "include_dir": _strip_inline_comment(str(values.get("include_dir", "include"))) or "include",
            "monitor_speed": _strip_inline_comment(str(values.get("monitor_speed", ""))),
            "flash_size": _parse_flash_size(str(values.get("board_upload.flash_size", "") or values.get("board_build.flash_size", ""))),
        }
        if info:
            env.update(
                {
                    "supported": framework in ("arduino", "") and platform in SUPPORTED_PLATFORMS,
                    "velxio_board": info["kind"],
                    "fqbn": info["fqbn"],
                    "family": info["family"],
                }
            )
        else:
            env.update({"supported": False, "velxio_board": None, "fqbn": None, "family": None})
        reasons = []
        if info is None:
            reasons.append(f"board '{board or '?'}' is not a board Velxio can simulate")
        if framework not in ("arduino", ""):
            reasons.append(f"framework '{framework}' is not supported (only arduino)")
        if platform not in SUPPORTED_PLATFORMS:
            reasons.append(f"platform '{platform or '?'}' is not bundled/supported")
        env["unsupported_reasons"] = reasons
        envs[name] = env
    return {
        "default_envs": default_envs,
        "envs": envs,
        "platformio": platformio,
    }


def _parse_flash_size(value: str) -> int | None:
    text = (value or "").strip().upper()
    m = re.match(r"^(\d+(?:\.\d+)?)\s*(MB|M|KB|K|B)?$", text)
    if not m:
        return None
    number = float(m.group(1))
    unit = m.group(2) or "B"
    mult = {"B": 1, "K": 1024, "KB": 1024, "M": 1024 * 1024, "MB": 1024 * 1024}[unit]
    return int(number * mult)


def select_env(cfg: dict[str, Any], env: str | None = None) -> dict[str, Any] | None:
    envs = cfg.get("envs") or {}
    if env:
        return envs.get(env)
    for name in cfg.get("default_envs") or []:
        if name in envs:
            return envs[name]
    if envs:
        return next(iter(envs.values()))
    return None


# ── Project import ───────────────────────────────────────────────────────────
def find_project_root(start: Path) -> Optional[Path]:
    start = start.resolve()
    for directory in (start, *start.parents):
        if (directory / "platformio.ini").is_file():
            return directory
    return None


def _collect_dir_files(project_dir: Path, env: dict[str, Any] | None) -> list[dict[str, str]]:
    files: dict[str, str] = {}
    ini = project_dir / "platformio.ini"
    if ini.is_file():
        files["platformio.ini"] = ini.read_text(encoding="utf-8", errors="replace")
    roots: list[Path] = []
    env = env or {}
    for key, default in (("src_dir", "src"), ("lib_dir", "lib"), ("include_dir", "include")):
        name = str(env.get(key) or default).strip().strip("/\\")
        if not name or name.startswith("..") or Path(name).is_absolute():
            continue
        d = (project_dir / name).resolve()
        try:
            d.relative_to(project_dir.resolve())
        except ValueError:
            continue
        if d.is_dir() and d not in roots:
            roots.append(d)
    for root in roots:
        for path in sorted(root.rglob("*")):
            if not path.is_file():
                continue
            rel_parts = path.relative_to(project_dir).parts
            if any(part in SKIP_DIRS for part in rel_parts):
                continue
            try:
                if path.stat().st_size > MAX_FILE_BYTES:
                    continue
                data = path.read_bytes()
            except OSError:
                continue
            if b"\x00" in data[:512]:
                continue
            files[path.relative_to(project_dir).as_posix()] = data.decode("utf-8", errors="replace")
    return [{"name": name, "content": content} for name, content in sorted(files.items())]


def _board_instance(env: dict[str, Any], files: list[dict[str, str]]) -> list[dict[str, Any]]:
    kind = env.get("velxio_board")
    if not kind:
        return []
    board_id = kind
    group_id = f"group-{board_id}"
    return [
        {
            "id": board_id,
            "boardKind": kind,
            "x": 100,
            "y": 100,
            "activeFileGroupId": group_id,
            "languageMode": "arduino",
        }
    ]


def _limitations_for_env(env: dict[str, Any] | None, files: list[dict[str, str]]) -> list[str]:
    notes: list[str] = []
    if env is None:
        return ["No [env:*] section was found in platformio.ini."]
    for reason in env.get("unsupported_reasons") or []:
        notes.append(f"Simulation of this environment is not supported: {reason}.")
    if env.get("lib_deps"):
        notes.append(
            f"lib_deps has {len(env['lib_deps'])} entries. PlatformIO downloads them on build when the registry is reachable; "
            "the bundled toolchains do not include registry libraries."
        )
    if any(f["name"].startswith("data/") for f in files):
        notes.append("The data/ folder (SPIFFS/LittleFS) is not flashed into the simulated board.")
    return notes


def _project_payload(
    *,
    project_dir: Path,
    name: str,
    cfg: dict[str, Any],
    env_name: str | None = None,
    extra_files: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    envs = cfg.get("envs") or {}
    chosen_name = env_name or next((n for n in cfg.get("default_envs") or [] if n in envs), None) or (next(iter(envs)) if envs else None)
    chosen = envs.get(chosen_name) if chosen_name else None
    files = extra_files if extra_files is not None else _collect_dir_files(project_dir, chosen)
    boards = _board_instance(chosen, files) if chosen else []
    group_id = boards[0]["activeFileGroupId"] if boards else "group-board"
    warnings = _limitations_for_env(chosen, files)
    if not boards:
        warnings.append("No Velxio-simulatable board was found; the project is imported as files only.")
    pio_meta = {
        "dir": str(project_dir),
        "env": chosen_name,
        "envs": {
            n: {
                "platform": e.get("platform"),
                "board": e.get("board"),
                "framework": e.get("framework"),
                "supported": bool(e.get("supported")),
                "velxio_board": e.get("velxio_board"),
                "fqbn": e.get("fqbn"),
                "lib_deps": e.get("lib_deps") or [],
                "unsupported_reasons": e.get("unsupported_reasons") or [],
            }
            for n, e in envs.items()
        },
        "default_envs": cfg.get("default_envs") or [],
    }
    return {
        "name": name,
        "board_type": boards[0]["boardKind"] if boards else "arduino-uno",
        "files": files,
        "file_groups": {group_id: files},
        "boards": boards,
        "components": [],
        "wires": [],
        "pio": pio_meta,
        "env": chosen_name,
        "envs": pio_meta["envs"],
        "default_envs": pio_meta["default_envs"],
        "supported": bool(chosen and chosen.get("supported")),
        "limitations": warnings,
    }


def import_project_dir(path: str | Path, *, env: str | None = None, name: str | None = None) -> dict[str, Any]:
    """Read an existing PlatformIO project folder (the folder open in VS Code)."""
    project_dir = Path(path).expanduser().resolve()
    if not project_dir.is_dir():
        return {"ok": False, "error": f"Folder not found: {project_dir}"}
    ini = project_dir / "platformio.ini"
    if not ini.is_file():
        return {"ok": False, "error": f"platformio.ini not found in {project_dir}"}
    cfg = parse_platformio_ini(ini.read_text(encoding="utf-8", errors="replace"))
    if env and env not in (cfg.get("envs") or {}):
        return {"ok": False, "error": f"Environment '{env}' is not in platformio.ini (found: {', '.join(cfg.get('envs') or {}) or 'none'})"}
    payload = _project_payload(project_dir=project_dir, name=name or project_dir.name, cfg=cfg, env_name=env)
    payload.update({"ok": True, "dir": str(project_dir), "pio_status": status()})
    return payload


def _safe_zip_extract(blob: bytes, dest: Path) -> None:
    import io

    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if name.startswith("/") or ".." in Path(name).parts or not name:
                raise ValueError(f"unsafe path in archive: {info.filename!r}")
            target = (dest / name).resolve()
            if dest.resolve() not in target.parents and target != dest.resolve():
                raise ValueError(f"unsafe path in archive: {info.filename!r}")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)


def import_project_zip(
    blob: bytes,
    *,
    env: str | None = None,
    name: str | None = None,
    target_dir: Path | None = None,
) -> dict[str, Any]:
    """Extract an uploaded PlatformIO project zip and import it."""
    dest = target_dir or (paths.data_dir() / "pio_projects" / f"zip-{int(time.time() * 1000)}")
    dest.mkdir(parents=True, exist_ok=True)
    try:
        _safe_zip_extract(blob, dest)
    except (zipfile.BadZipFile, ValueError) as exc:
        shutil.rmtree(dest, ignore_errors=True)
        return {"ok": False, "error": f"Invalid PlatformIO project zip: {exc}"}
    root = dest
    if not (dest / "platformio.ini").is_file():
        # A zip with a single top-level folder (project/...): import from there.
        nested = [d for d in sorted(dest.iterdir()) if d.is_dir() and (d / "platformio.ini").is_file()]
        if len(nested) == 1:
            root = nested[0]
        elif nested:
            root = nested[0]
    payload = import_project_dir(root, env=env, name=name or root.name)
    payload.pop("pio_status", None)
    return payload


def materialize_files(
    files: list[dict[str, str]],
    *,
    env: str | None = None,
    name: str | None = None,
    target_dir: Path | None = None,
) -> dict[str, Any]:
    """Write uploaded/editor files into a folder and import it."""
    if not any(f.get("name", "").replace("\\", "/").split("/")[-1] == "platformio.ini" for f in files):
        return {"ok": False, "error": "files do not include platformio.ini"}
    dest = target_dir or (paths.data_dir() / "pio_projects" / f"files-{int(time.time() * 1000)}")
    dest.mkdir(parents=True, exist_ok=True)
    for f in files:
        name_ = str(f.get("name") or "").replace("\\", "/")
        if not name_ or name_.startswith("/") or ".." in Path(name_).parts:
            return {"ok": False, "error": f"unsafe file name: {name_!r}"}
        target = (dest / name_).resolve()
        if dest.resolve() not in target.parents:
            return {"ok": False, "error": f"unsafe file name: {name_!r}"}
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(f.get("content") or ""), encoding="utf-8")
    payload = import_project_dir(dest, env=env, name=name)
    payload.pop("pio_status", None)
    return payload


# ── Firmware artifacts ───────────────────────────────────────────────────────
def _latest_mtime(root: Path, env: dict[str, Any]) -> float:
    newest = 0.0
    candidates = [root / "platformio.ini"]
    for key, default in (("src_dir", "src"), ("lib_dir", "lib"), ("include_dir", "include")):
        name = str(env.get(key) or default).strip().strip("/\\")
        if name and not name.startswith(".."):
            candidates.append(root / name)
    for path in candidates:
        if path.is_file():
            try:
                newest = max(newest, path.stat().st_mtime)
            except OSError:
                pass
            continue
        if not path.is_dir():
            continue
        for sub in path.rglob("*"):
            if sub.is_file() and not any(part in SKIP_DIRS for part in sub.parts):
                try:
                    newest = max(newest, sub.stat().st_mtime)
                except OSError:
                    pass
    return newest


def _firmware_files(project_dir: Path, env_name: str, env: dict[str, Any]) -> dict[str, Path | None]:
    bdir = project_dir / ".pio" / "build" / env_name
    family = env.get("family")
    out: dict[str, Path | None] = {
        "hex": None,
        "bin": None,
        "uf2": None,
        "elf": None,
        "bootloader": None,
        "partitions": None,
    }
    if family == "avr":
        out["hex"] = bdir / "firmware.hex"
    elif family == "rp2040":
        out["bin"] = bdir / "firmware.bin"
        out["uf2"] = bdir / "firmware.uf2"
    elif family == "esp32":
        out["bootloader"] = bdir / "bootloader.bin"
        out["partitions"] = bdir / "partitions.bin"
        out["bin"] = bdir / "firmware.bin"
    out["elf"] = bdir / "firmware.elf"
    return out


def _outputs_exist(files: dict[str, Path | None], family: str | None) -> bool:
    if family == "avr":
        return bool(files["hex"] and files["hex"].is_file())
    if family == "rp2040":
        return bool(files["bin"] and files["bin"].is_file())
    if family == "esp32":
        return bool(
            files["bin"] and files["bin"].is_file()
            and files["bootloader"] and files["bootloader"].is_file()
            and files["partitions"] and files["partitions"].is_file()
        )
    return False


def _merge_esp32(project_dir: Path, env_name: str, env: dict[str, Any], files: dict[str, Path | None]) -> bytes:
    """Merge bootloader + partition table + app into one flash image."""
    flash_size = env.get("flash_size") or 4 * 1024 * 1024
    flash = bytearray(b"\xff" * flash_size)
    offset = int(env.get("bootloader_offset") or 0x1000)
    placements = [
        (offset, files["bootloader"]),
        (0x8000, files["partitions"]),
        (0x10000, files["bin"]),
    ]
    for addr, path in placements:
        if path is None or not path.is_file():
            raise FileNotFoundError(f"missing {path.name if path else 'file'} in .pio/build/{env_name}")
        data = path.read_bytes()
        if addr + len(data) > len(flash):
            flash.extend(b"\xff" * (addr + len(data) - len(flash)))
        flash[addr:addr + len(data)] = data
    # Trim erased tail like the arduino-cli ESP32 path (issue #101).
    keep = len(bytes(flash).rstrip(b"\xff"))
    app = files["bin"]
    if app is not None:
        keep = max(keep, 0x10000 + app.stat().st_size)
    return bytes(flash[:keep])


def _artifact_result(project_dir: Path, env_name: str, env: dict[str, Any], *, stdout: str, stderr: str, cached: bool) -> dict[str, Any]:
    files = _firmware_files(project_dir, env_name, env)
    family = env.get("family")
    base = {
        "success": True,
        "hex_content": None,
        "binary_content": None,
        "binary_type": None,
        "uf2_content": None,
        "stdout": stdout,
        "stderr": stderr,
        "error": None,
        "cached": cached,
        "compiler": "platformio",
        "pio_env": env_name,
        "pio_board": env.get("board"),
        "board_fqbn": env.get("fqbn"),
    }
    if family == "avr":
        hex_file = files["hex"]
        if not hex_file or not hex_file.is_file():
            return {**base, "success": False, "error": f"AVR firmware not found after build (.pio/build/{env_name}/firmware.hex)"}
        return {**base, "hex_content": hex_file.read_text(encoding="utf-8", errors="replace")}
    if family == "rp2040":
        bin_file = files["bin"]
        if not bin_file or not bin_file.is_file():
            return {**base, "success": False, "error": f"RP2040 firmware not found after build (.pio/build/{env_name}/firmware.bin)"}
        b64 = base64.b64encode(bin_file.read_bytes()).decode("ascii")
        uf2_b64 = None
        if files["uf2"] and files["uf2"].is_file():
            uf2_b64 = base64.b64encode(files["uf2"].read_bytes()).decode("ascii")
        return {**base, "binary_content": b64, "binary_type": "bin", "uf2_content": uf2_b64}
    if family == "esp32":
        try:
            image = _merge_esp32(project_dir, env_name, env, files)
        except (OSError, FileNotFoundError) as exc:
            return {**base, "success": False, "error": f"ESP32 firmware is incomplete after build: {exc}"}
        return {**base, "binary_content": base64.b64encode(image).decode("ascii"), "binary_type": "bin"}
    return {**base, "success": False, "error": "Unsupported PlatformIO platform/family for simulation"}


# ── Compilation ──────────────────────────────────────────────────────────────
def compile_project(
    project_dir: str | Path,
    *,
    env: str | None = None,
    force: bool = False,
    for_hardware: bool = False,
    extra_env: dict[str, str] | None = None,
    timeout: int = 1200,
) -> dict[str, Any]:
    """Build a PlatformIO project folder and return a CompileResponse dict.

    Reuses the existing ``.pio/build/<env>`` output when it is newer than all
    sources, and lets PlatformIO use its own incremental cache otherwise.
    """
    root = Path(project_dir).expanduser().resolve()
    ini = root / "platformio.ini"
    if not ini.is_file():
        return {"success": False, "stdout": "", "stderr": "", "error": f"platformio.ini not found in {root}", "compiler": "platformio"}
    try:
        cfg = parse_platformio_ini(ini.read_text(encoding="utf-8", errors="replace"))
    except ValueError as exc:
        return {"success": False, "stdout": "", "stderr": "", "error": str(exc), "compiler": "platformio"}
    chosen = select_env(cfg, env)
    if chosen is None:
        return {
            "success": False,
            "stdout": "",
            "stderr": "",
            "error": f"Environment '{env}' not found in platformio.ini",
            "compiler": "platformio",
        }
    env_name = chosen["name"]
    if not chosen.get("supported"):
        reason = "; ".join(chosen.get("unsupported_reasons") or ["unsupported platform or board"])
        return {
            "success": False,
            "stdout": "",
            "stderr": "",
            "error": f"Cannot simulate PlatformIO env '{env_name}': {reason}",
            "compiler": "platformio",
            "pio_env": env_name,
        }
    info = find_pio()
    if not info["available"]:
        return {
            "success": False,
            "stdout": "",
            "stderr": "",
            "error": (
                "PlatformIO is not available. Install PlatformIO Core (pio) or use the "
                "velxio executable that bundles it."
            ),
            "compiler": "platformio",
            "pio_env": env_name,
        }
    if info["source"] == "bundled" and chosen["platform"] not in info["platforms"]:
        return {
            "success": False,
            "stdout": "",
            "stderr": "",
            "error": (
                f"Platform '{chosen['platform']}' is not bundled. Install PlatformIO and "
                f"the platform, or choose an atmelavr / espressif32 / raspberrypi board."
            ),
            "compiler": "platformio",
            "pio_env": env_name,
        }

    art = _firmware_files(root, env_name, chosen)
    if not force and _outputs_exist(art, chosen.get("family")):
        newest = _latest_mtime(root, chosen)
        out_mtime = max(p.stat().st_mtime for p in art.values() if p and p.is_file())
        if out_mtime >= newest:
            result = _artifact_result(
                root, env_name, chosen,
                stdout=f"[pio] {env_name}: built output is newer than the sources; reusing .pio/build/{env_name}\n",
                stderr="",
                cached=True,
            )
            if result.get("success"):
                return result

    env_vars = _build_env(info, for_hardware=for_hardware, family=chosen.get("family"))
    if extra_env:
        env_vars.update(extra_env)
    started = time.time()
    with _lock_for(root):
        # Another request may have finished the same build while we waited.
        if not force and _outputs_exist(art, chosen.get("family")):
            newest = _latest_mtime(root, chosen)
            out_mtime = max(p.stat().st_mtime for p in art.values() if p and p.is_file())
            if out_mtime >= newest:
                return _artifact_result(
                    root, env_name, chosen,
                    stdout=f"[pio] {env_name}: built output is newer than the sources; reusing .pio/build/{env_name}\n",
                    stderr="",
                    cached=True,
                )
        run = _run_pio(info, ["run", "-d", str(root), "-e", env_name], env=env_vars, timeout=timeout)
    elapsed = round(time.time() - started, 1)
    log_head = f"[pio] {info['source']} PlatformIO: pio run -d {root.name} -e {env_name}\n[pio] source: {info.get('path') or info.get('core_dir')}\n"
    stdout = log_head + (run.get("stdout") or "")
    stderr = run.get("stderr") or ""
    if run.get("returncode") != 0:
        tail = "\n".join((stderr or stdout).splitlines()[-25:])
        return {
            "success": False,
            "stdout": stdout,
            "stderr": stderr,
            "error": f"PlatformIO build failed for env '{env_name}'. {tail[-600:]}".strip(),
            "compiler": "platformio",
            "pio_env": env_name,
            "pio_source": info.get("source"),
            "elapsed_s": elapsed,
        }
    result = _artifact_result(root, env_name, chosen, stdout=stdout, stderr=stderr, cached=False)
    result.update({"pio_source": info.get("source"), "elapsed_s": elapsed})
    return result


def _generated_ini(board: str, platform: str) -> str:
    return f"[env:velxio]\nplatform = {platform}\nboard = {board}\nframework = arduino\n"


def _write_build_files(project_dir: Path, files: list[dict[str, str]]) -> None:
    wrote_source = False
    for entry in files:
        name = str(entry.get("name") or "").replace("\\", "/")
        if not name or name.startswith("/") or ".." in Path(name).parts:
            continue
        content = str(entry.get("content") or "")
        lower = name.lower()
        if lower.endswith((".hex", ".bin", ".uf2", ".elf", ".o", ".a")):
            continue
        if lower.endswith(".ino") and "Arduino.h" not in content:
            content = "#include <Arduino.h>\n" + content
        rel = name
        if not rel.startswith(("src/", "lib/", "include/")):
            if rel != "platformio.ini":
                rel = f"src/{rel}"
        target = (project_dir / rel).resolve()
        if project_dir.resolve() not in target.parents:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        if rel.startswith("src/") and lower.endswith((".ino", ".cpp", ".c", ".cc", ".cxx")):
            wrote_source = True
    if not wrote_source and not any((project_dir / "src").glob("*")):
        (project_dir / "src").mkdir(parents=True, exist_ok=True)
        (project_dir / "src" / "main.cpp").write_text(
            "#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n", encoding="utf-8"
        )


def compile_files(
    files: list[dict[str, str]],
    board_fqbn: str = "arduino:avr:uno",
    *,
    force: bool = False,
    for_hardware: bool = False,
    timeout: int = 1200,
) -> Optional[dict[str, Any]]:
    """PIO-first compile for an editor file set (no platformio.ini).

    Returns None when PIO is not available or the FQBN has no PlatformIO
    mapping, so the caller can fall back to the legacy compilers.
    """
    pio_board = FQBN_TO_PIO.get(board_fqbn) or FQBN_TO_PIO.get((board_fqbn or "").split(":cpu=")[0])
    if not pio_board:
        return None
    info = find_pio()
    if not info["available"]:
        return None
    meta = BOARDS[pio_board]
    if info["source"] == "bundled" and meta["platform"] not in info["platforms"]:
        return None
    with tempfile.TemporaryDirectory(prefix="velxio-pio-") as temp_dir:
        root = Path(temp_dir) / "project"
        root.mkdir()
        (root / "platformio.ini").write_text(_generated_ini(pio_board, meta["platform"]), encoding="utf-8")
        _write_build_files(root, files)
        return compile_project(
            root,
            env="velxio",
            force=force,
            for_hardware=for_hardware,
            timeout=timeout,
        )


def compile_with_ini_files(
    files: list[dict[str, str]],
    *,
    env: str | None = None,
    force: bool = False,
    for_hardware: bool = False,
    timeout: int = 1200,
) -> dict[str, Any]:
    """Compile a PlatformIO project supplied as editor files (platformio.ini included)."""
    info = find_pio()
    if not info["available"]:
        return {
            "success": False,
            "stdout": "",
            "stderr": "",
            "error": "PlatformIO is not available. Install PlatformIO Core (pio) or use the velxio executable that bundles it.",
            "compiler": "platformio",
        }
    with tempfile.TemporaryDirectory(prefix="velxio-pio-") as temp_dir:
        root = Path(temp_dir) / "project"
        root.mkdir()
        _write_build_files(root, files)
        return compile_project(
            root, env=env, force=force, for_hardware=for_hardware, timeout=timeout
        )


# ── Local project integration (store / compile route) ────────────────────────
def local_project_pio(project_id: str | None) -> dict[str, Any] | None:
    """PIO metadata of a saved local project whose folder exists on disk."""
    if not project_id:
        return None
    try:
        from app.local.store import get_store

        proj = get_store().get_project(project_id)
    except Exception:
        return None
    if not proj:
        return None
    meta = proj.get("pio")
    if isinstance(meta, str):
        try:
            meta = json.loads(meta)
        except ValueError:
            meta = None
    if not isinstance(meta, dict):
        return None
    directory = meta.get("dir")
    if not directory or not (Path(directory) / "platformio.ini").is_file():
        return None
    return meta


def request_project(project_id: str | None, files: list[dict[str, str]]) -> dict[str, Any] | None:
    """Describe the PlatformIO project a compile request refers to (if any).

    Returns ``{"dir": ...}`` for a linked local project, ``{"files": ...,
    "env": ...}`` for a project whose files contain platformio.ini, or None.
    """
    meta = local_project_pio(project_id)
    if meta is not None:
        return {"dir": meta.get("dir"), "env": meta.get("env")}
    if any(f.get("name", "").replace("\\", "/").split("/")[-1] == "platformio.ini" for f in files):
        env = None
        try:
            ini = next(f["content"] for f in files if f.get("name", "").replace("\\", "/").split("/")[-1] == "platformio.ini")
            cfg = parse_platformio_ini(ini)
            chosen = select_env(cfg)
            env = chosen["name"] if chosen else None
        except Exception:
            env = None
        return {"files": files, "env": env}
    return None


def dir_fingerprint(project_dir: str | Path) -> str:
    """Cache key for a folder-linked project: changes when sources change."""
    root = Path(project_dir)
    parts: list[str] = []
    try:
        ini = root / "platformio.ini"
        if ini.is_file():
            cfg = parse_platformio_ini(ini.read_text(encoding="utf-8", errors="replace"))
            chosen = select_env(cfg)
            if chosen:
                parts.append(f"env={chosen['name']}")
    except Exception:
        chosen = None
    for name in ("platformio.ini", "src", "lib", "include"):
        path = root / name
        if path.is_file():
            st = path.stat()
            parts.append(f"{name}:{st.st_mtime_ns}:{st.st_size}")
        elif path.is_dir():
            for sub in sorted(p for p in path.rglob("*") if p.is_file() and not any(x in SKIP_DIRS for x in p.parts)):
                try:
                    st = sub.stat()
                    parts.append(f"{sub.relative_to(root)}:{st.st_mtime_ns}:{st.st_size}")
                except OSError:
                    continue
    return "|".join(parts)


def pio_first_enabled() -> bool:
    """True when ordinary sketches should be compiled by PlatformIO first.

    Enabled when the bundled PlatformIO core is extracted (the Velxio Local
    executable) or with VELXIO_PIO_FIRST=1 in a source checkout. Imported
    PlatformIO projects use any available pio regardless of this switch.
    """
    if os.environ.get("VELXIO_PIO_FIRST", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    return bundled_core_dir() is not None


def compile_request(
    files: list[dict[str, str]],
    board_fqbn: str = "arduino:avr:uno",
    *,
    project_id: str | None = None,
    language: str | None = None,
    for_hardware: bool = False,
    env: str | None = None,
    force: bool = False,
) -> tuple[bool, dict[str, Any] | None]:
    """Compile route entry point.

    Returns ``(handled, result)``. ``handled=False`` means the caller should
    use the legacy compiler path. Pure ESP-IDF mode is never handled here.
    """
    if (language or "").lower() == "espidf":
        return False, None
    target = request_project(project_id, files)
    if target is not None:
        if target.get("dir"):
            result = compile_project(
                target["dir"], env=env or target.get("env"), force=force, for_hardware=for_hardware
            )
            result["board_fqbn"] = result.get("board_fqbn") or board_fqbn
            return True, result
        result = compile_with_ini_files(
            target.get("files") or files, env=env or target.get("env"), force=force, for_hardware=for_hardware
        )
        return True, result
    # PIO-first for ordinary editor files when PlatformIO is ready.
    if not pio_first_enabled():
        return False, None
    result = compile_files(files, board_fqbn, force=force, for_hardware=for_hardware)
    if result is None:
        return False, None
    # A PIO infrastructure failure (missing platform/tool offline) falls back
    # to the legacy compiler so existing boards keep working.
    err = (result.get("error") or "").lower()
    infra_markers = (
        "unknownpackageerror",
        "could not find a package",
        "platform manager: installing",
        "is not bundled",
        "platformio is not available",
        "could not start platformio",
    )
    if not result.get("success") and any(m in err for m in infra_markers):
        return False, None
    return True, result

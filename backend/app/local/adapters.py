"""Pluggable runtime adapters for emulator / black-box binaries.

The open-source tree has no QEMU binaries for ESP32, STM32 or Raspberry Pi.
This module looks for user-supplied binaries or vendor packages in the
adapters directory (default: ``<data_dir>/adapters``) and exposes their state.
Nothing closed-source is bundled in the repository or the executable.

Layout (see ``runtime/adapters/README.md``):

    adapters/qemu/libqemu-xtensa.{so,dll,dylib}
    adapters/qemu/libqemu-riscv32.{so,dll,dylib}
    adapters/qemu/esp32-v3-rom.bin, esp32c3-rom.bin, esp32s3_rev0_rom.bin, ...
    adapters/stm32/libqemu-arm.{so,dll}            (optional vendor adapter)
    adapters/pi/qemu-system-aarch64[.exe] + boot image
    backend/app/pro_boards/                         (optional Python adapter package)
"""
from __future__ import annotations

import importlib.util
import os
import shutil
import sys
from pathlib import Path
from typing import Any

from app.local import paths, toolchains

LIB_EXT = ".dll" if sys.platform == "win32" else (".dylib" if sys.platform == "darwin" else ".so")
EXE_EXT = ".exe" if sys.platform == "win32" else ""

ADAPTER_MISSING_MESSAGES = {
    "stm32": (
        "STM32 emulation is not installed in this local build. "
        "Add the vendor STM32 adapter files under the adapters/stm32 folder "
        "(or install an app.pro_boards package) and restart. "
        "No paywall is involved: the emulator binary itself is optional and user-supplied."
    ),
    "pi": (
        "Raspberry Pi Linux emulation is not installed in this local build. "
        "Add qemu-system-aarch64 and the boot image under the adapters/pi folder "
        "(or install an app.pro_boards package) and restart. "
        "No paywall is involved: the emulator binary itself is optional and user-supplied."
    ),
    "esp32": (
        "ESP32 QEMU libraries are not installed. Place libqemu-xtensa{ext} and "
        "libqemu-riscv32{ext} plus the ESP32 ROM files in the adapters/qemu folder "
        "(or set VELXIO_QEMU_PATH). No paywall is involved."
    ),
}


def _has_pro_boards() -> bool:
    try:
        return importlib.util.find_spec("app.pro_boards") is not None
    except Exception:
        return False


def _esp32_files() -> dict[str, str | None]:
    qdir = paths.qemu_adapter_dir()
    xtensa = qdir / f"libqemu-xtensa{LIB_EXT}"
    riscv = qdir / f"libqemu-riscv32{LIB_EXT}"
    env_xtensa = os.environ.get("QEMU_ESP32_LIB", "")
    env_riscv = os.environ.get("QEMU_RISCV32_LIB", "")
    qemu_path_env = os.environ.get("VELXIO_QEMU_PATH", "")
    alt = Path(qemu_path_env) if qemu_path_env else None
    found_xtensa = next(
        (str(p) for p in [Path(env_xtensa) if env_xtensa else None, xtensa, (alt / xtensa.name) if alt else None] if p and p.is_file()),
        None,
    )
    found_riscv = next(
        (str(p) for p in [Path(env_riscv) if env_riscv else None, riscv, (alt / riscv.name) if alt else None] if p and p.is_file()),
        None,
    )
    roms = {}
    for name in ("esp32-v3-rom.bin", "esp32-v3-rom-app.bin", "esp32c3-rom.bin", "esp32s3_rev0_rom.bin"):
        p = qdir / name
        if p.is_file():
            roms[name] = str(p)
    return {"xtensa": found_xtensa, "riscv": found_riscv, **roms}


def _stm32_files() -> dict[str, str | None]:
    d = paths.adapters_dir() / "stm32"
    arm = next((str(p) for p in [d / f"libqemu-arm{LIB_EXT}", d / f"libqemu-arm{LIB_EXT}".replace("libqemu-", "")] if p.is_file()), None)
    return {"lib": arm}


def _pi_files() -> dict[str, str | None]:
    d = paths.adapters_dir() / "pi"
    qemu = next((str(p) for p in [d / f"qemu-system-aarch64{EXE_EXT}", Path(shutil.which("qemu-system-aarch64") or "")] if str(p) and p.is_file()), None)
    images = [str(p) for p in d.glob("*") if p.is_file() and p.suffix.lower() in (".img", ".qcow2", ".zst")]
    return {"qemu": qemu, "images": images}


def detect() -> dict[str, Any]:
    """Summary of every optional runtime dependency and adapter."""
    paths.ensure_dirs()
    esp = _esp32_files()
    stm = _stm32_files()
    pi = _pi_files()
    pro_boards = _has_pro_boards()
    arduino_cli = toolchains.locate_arduino_cli()
    pio_state = {}
    try:
        from app.local import pio as pio_local

        pio_state = pio_local.find_pio()
    except Exception:
        pass
    esp_ok = bool(esp.get("xtensa")) and bool(esp.get("riscv"))
    return {
        "data_dir": str(paths.data_dir()),
        "adapters_dir": str(paths.adapters_dir()),
        "db_path": str(paths.db_path()),
        "frontend_dist": str(paths.frontend_dist_dir() or ""),
        "esp32": {
            "available": esp_ok,
            "xtensa": esp.get("xtensa"),
            "riscv": esp.get("riscv"),
            "roms": [k for k in esp if k not in ("xtensa", "riscv")],
            "note": ADAPTER_MISSING_MESSAGES["esp32"].format(ext=LIB_EXT)
            if not (esp.get("xtensa") and esp.get("riscv"))
            else "",
        },
        "stm32": {
            "available": bool(stm.get("lib")) or pro_boards,
            "lib": stm.get("lib"),
            "adapter_package": pro_boards,
            "note": ADAPTER_MISSING_MESSAGES["stm32"] if not (stm.get("lib") or pro_boards) else "",
        },
        "pi": {
            "available": bool(pi.get("qemu") and pi.get("images")) or pro_boards,
            "qemu": pi.get("qemu"),
            "images": pi.get("images"),
            "adapter_package": pro_boards,
            "note": ADAPTER_MISSING_MESSAGES["pi"] if not (pi.get("qemu") and pi.get("images")) or pro_boards else "",
        },
        "arduino_cli": {"available": bool(arduino_cli), "path": arduino_cli},
        "platformio": {
            "available": bool(pio_state.get("available")),
            "source": pio_state.get("source"),
            "path": pio_state.get("path"),
            "platforms": pio_state.get("platforms") or [],
        },
        "toolchains": toolchains.status(),
        "espidf": {
            "available": bool(os.environ.get("IDF_PATH") or Path("/opt/esp-idf-v5").is_dir()),
            "path": os.environ.get("IDF_PATH") or ("/opt/esp-idf-v5" if Path("/opt/esp-idf-v5").is_dir() else None),
        },
    }


def missing_message(board: str) -> str:
    kind = "stm32" if "stm32" in board else ("pi" if "raspberry" in board or "unihiker" in board else "esp32")
    return ADAPTER_MISSING_MESSAGES[kind].format(ext=LIB_EXT)


_registered = False


def install_ws_handler() -> None:
    """Handle the STM32 / Pi simulation messages locally.

    When the optional adapter package is installed, its handler is registered
    before this one and gets the message first. Otherwise we answer with a
    clear "adapter not installed" error instead of the old Pro paywall message.
    """
    global _registered
    if _registered:
        return
    from app.core.hooks import register_ws_sim_handler

    stm_or_pi_prefixes = (
        "start_pi", "stop_pi", "serial_input", "gpio_in", "pin_change",
        "pi_sensor_state", "pi_uart_rx", "pi_attach_slave", "pi_detach_slave",
        "pi_bus_reply", "pi_bus_topology", "pi_bus_regs", "pi_bus_attrs",
        "pi_sensor_attach", "pi_sensor_update", "pi_sensor_detach",
        "start_stm32", "stop_stm32", "stm32_load_firmware", "stm32_gpio_in",
        "stm32_serial_input", "stm32_sensor_attach", "stm32_sensor_update",
        "stm32_sensor_detach", "stm32_bus_map", "stm32_bus_attrs",
        "start_picow", "stop_picow", "picow_packet_out",
    )

    async def handler(websocket, client_id, msg_type, msg_data, callback):
        if msg_type not in stm_or_pi_prefixes:
            return False
        if msg_type == "start_stm32":
            board = str(msg_data.get("board") or "stm32")
            info = detect()["stm32"]
            if not info["available"]:
                await callback("error", {"message": missing_message(board), "code": "adapter_missing"})
            else:
                await callback("error", {"message": "STM32 adapter files found, but no STM32 emulator backend is wired. Install an app.pro_boards adapter package.", "code": "adapter_unavailable"})
            return True
        if msg_type == "start_pi":
            board = str(msg_data.get("board") or "raspberry-pi-3")
            info = detect()["pi"]
            if not info["available"]:
                await callback("error", {"message": missing_message(board), "code": "adapter_missing"})
            else:
                await callback("error", {"message": "Raspberry Pi QEMU files found, but no Pi emulator backend is wired. Install an app.pro_boards adapter package.", "code": "adapter_unavailable"})
            return True
        if msg_type in ("start_picow",):
            await callback("error", {"message": "Pico W Wi-Fi bridge is not installed. Add the optional network adapter package.", "code": "adapter_missing"})
            return True
        # Other lane messages: swallow so the route never prints the Pro text.
        return True

    register_ws_sim_handler(handler)
    _registered = True


def configure() -> None:
    """Called at startup: point QEMU lookups at the adapters dir and install hooks."""
    paths.ensure_dirs()
    qdir = paths.qemu_adapter_dir()
    if "VELXIO_QEMU_PATH" not in os.environ and qdir.is_dir():
        os.environ["VELXIO_QEMU_PATH"] = str(qdir)
    # Remove the old paywall text from any message that still references it.
    try:
        from app.services import board_access

        board_access.PRO_BOARD_MESSAGE = (
            "This board's emulator binary is not installed. Add the optional adapter files "
            "under the adapters folder (see README). No paywall is involved."
        )
    except Exception:
        pass
    install_ws_handler()

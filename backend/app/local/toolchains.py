"""Bundled Arduino toolchains for the local executable.

The Windows/Linux executable carries one archive, ``toolchains/toolchains.zip``
inside the PyInstaller bundle. It holds:

    arduino-cli/arduino-cli[.exe]
    arduino-data/arduino-cli.yaml
    arduino-data/packages/<vendor>/hardware/<arch>/<version>/...
    arduino-data/packages/<vendor>/tools/<tool>/<version>/...

(Arduino AVR, Raspberry Pi Pico / RP2040 and ESP32 cores pre-installed, plus
the compilers and upload tools those cores use.)

On the first ``serve`` or ``compile`` the archive is extracted once into
``<data_dir>/tools/toolchains`` and the environment points arduino-cli at that
private data directory, so nothing is downloaded and the user's own Arduino
installation is not touched. Later runs reuse the extracted copy.
"""
from __future__ import annotations

import json
import os
import stat
import shutil
import sys
import zipfile
from pathlib import Path
from typing import Any, Callable, Optional

from app.local import paths

EXE_EXT = ".exe" if sys.platform == "win32" else ""
BUNDLE_ENV = "VELXIO_TOOLCHAIN_BUNDLE"
BUNDLE_REL = Path("toolchains") / "toolchains.zip"
# Layout inside the archive: manifest at root, CLI + arduino data beside it.
ARDUINO_CLI_DIR = "arduino-cli"
ARDUINO_DATA_DIR = "arduino-data"
MANIFEST_NAME = "manifest.json"


def bundle_path() -> Optional[Path]:
    """Path of the toolchain archive shipped inside the executable."""
    explicit = os.environ.get(BUNDLE_ENV, "").strip()
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit).expanduser())
    candidates += [
        paths.bundle_dir() / BUNDLE_REL,
        # Source checkout: runtime/toolchains/toolchains.zip (bundle_dir() is
        # the repository root there, so this is the same relative location).
        paths.bundle_dir() / "runtime" / BUNDLE_REL,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def install_dir() -> Path:
    """Where the bundled archive is extracted (persistent, per user)."""
    return paths.tools_dir() / "toolchains"


def _manifest_path() -> Path:
    return install_dir() / MANIFEST_NAME


def _read_manifest() -> Optional[dict]:
    try:
        return json.loads(_manifest_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _pio_platforms() -> list[str]:
    """Platforms in the extracted bundled PlatformIO core dir."""
    pdir = install_dir() / "platformio" / "platforms"
    if not pdir.is_dir():
        return []
    return sorted(p.name for p in pdir.iterdir() if p.is_dir())


def is_extracted() -> bool:
    """True when a complete extracted toolchain tree is present.

    Accepts both layouts: the legacy arduino-cli archive and the
    PlatformIO-first archive (``platformio/platforms``).
    """
    if not _manifest_path().is_file():
        return False
    if _pio_platforms():
        return True
    data = install_dir() / ARDUINO_DATA_DIR / "packages"
    cli = install_dir() / ARDUINO_CLI_DIR / f"arduino-cli{EXE_EXT}"
    return data.is_dir() and cli.is_file()


def locate_arduino_cli() -> Optional[str]:
    """Find arduino-cli: extracted bundle first, then PATH."""
    explicit = os.environ.get("ARDUINO_CLI_BIN", "").strip()
    bundled = install_dir() / ARDUINO_CLI_DIR / f"arduino-cli{EXE_EXT}"
    candidates = [
        Path(explicit) if explicit else None,
        bundled,
    ]
    for candidate in candidates:
        if candidate and candidate.is_file():
            return str(candidate)
    return shutil.which("arduino-cli")


def _restore_exec_bits(root: Path) -> None:
    """Zip does not store POSIX modes; give extracted binaries their +x bit."""
    if os.name == "nt":
        return
    for path in root.rglob("*"):
        try:
            if not path.is_file():
                continue
            mode = path.stat().st_mode
            if mode & stat.S_IXUSR:
                continue
            if path.parent.name == "bin":
                path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
                continue
            with open(path, "rb") as fh:
                magic = fh.read(4)
            if magic == b"\x7fELF":
                path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        except OSError:
            continue


def extract(
    progress: Optional[Callable[[int, int], None]] = None,
) -> bool:
    """Extract the bundled toolchain archive into ``install_dir()``.

    Returns True when a usable extracted tree exists afterwards. Does nothing
    (and returns False) when no archive is bundled and nothing is extracted.
    """
    if is_extracted():
        return True
    zip_path = bundle_path()
    if zip_path is None:
        return False

    dest = install_dir()
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".extracting")
    if tmp.exists():
        shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)

    with zipfile.ZipFile(zip_path) as zf:
        entries = zf.infolist()
        total = sum(max(0, info.file_size) for info in entries) or 1
        done = 0
        for info in entries:
            zf.extract(info, tmp)
            done += max(0, info.file_size)
            if progress is not None:
                try:
                    progress(done, total)
                except Exception:
                    pass
    _restore_exec_bits(tmp)

    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    try:
        tmp.rename(dest)
    except OSError:
        # Windows: a file may still be locked by an old process. Copy instead.
        shutil.copytree(tmp, dest, dirs_exist_ok=True)
        shutil.rmtree(tmp, ignore_errors=True)
    return is_extracted()


def _prepend_path(directory: Path) -> None:
    current = os.environ.get("PATH", "")
    parts = current.split(os.pathsep) if current else []
    entry = str(directory)
    if entry.lower() not in {p.lower() for p in parts if p}:
        os.environ["PATH"] = entry + (os.pathsep + current if current else "")


def configure_env(
    extract_bundle: bool = True,
    progress: Optional[Callable[[int, int], None]] = None,
) -> dict[str, Any]:
    """Point arduino-cli at the bundled data dir and put it on PATH.

    Idempotent and safe when no toolchain archive is bundled: it then only
    exports what already exists (an extracted tree, or system arduino-cli).
    """
    extracted_now = False
    if extract_bundle:
        before = is_extracted()
        try:
            extract(progress=progress)
            extracted_now = not before and is_extracted()
        except Exception as exc:  # pragma: no cover - disk/permission errors
            print(f"[velxio] warning: could not extract bundled toolchains: {exc}", file=sys.stderr)

    inst = install_dir()
    cli = locate_arduino_cli()
    if cli:
        _prepend_path(Path(cli).parent)
        os.environ.setdefault("ARDUINO_CLI_BIN", cli)
    data = inst / ARDUINO_DATA_DIR
    if data.is_dir():
        os.environ.setdefault("ARDUINO_DIRECTORIES_DATA", str(data))
        downloads = inst / "arduino-downloads"
        user = inst / "arduino-user"
        downloads.mkdir(parents=True, exist_ok=True)
        user.mkdir(parents=True, exist_ok=True)
        os.environ.setdefault("ARDUINO_DIRECTORIES_DOWNLOADS", str(downloads))
        os.environ.setdefault("ARDUINO_DIRECTORIES_USER", str(user))
    pio_core = inst / "platformio"
    if (pio_core / "platforms").is_dir():
        # The bundled PlatformIO core dir. A user-set PLATFORMIO_CORE_DIR wins.
        os.environ.setdefault("PLATFORMIO_CORE_DIR", str(pio_core))
    return {"extracted_now": extracted_now, **status()}


def _installed_cores() -> list[str]:
    """Installed cores, read from the extracted package tree (no subprocess)."""
    cores: list[str] = []
    packages = install_dir() / ARDUINO_DATA_DIR / "packages"
    if not packages.is_dir():
        return cores
    for vendor_dir in sorted(packages.iterdir()):
        hardware = vendor_dir / "hardware"
        if not hardware.is_dir():
            continue
        for arch_dir in sorted(hardware.iterdir()):
            if not arch_dir.is_dir():
                continue
            for version_dir in sorted(arch_dir.iterdir()):
                if version_dir.is_dir():
                    cores.append(f"{vendor_dir.name}:{arch_dir.name}@{version_dir.name}")
    return cores


def status() -> dict[str, Any]:
    """Bundled/extracted toolchain state for status endpoints and the CLI."""
    bp = bundle_path()
    manifest = _read_manifest() or {}
    extracted = is_extracted()
    pio_core = install_dir() / "platformio"
    return {
        "bundled": bool(bp),
        "bundle_path": str(bp) if bp else None,
        "bundle_size_mb": round(bp.stat().st_size / (1024 * 1024), 1) if bp else None,
        "extracted": extracted,
        "install_dir": str(install_dir()),
        "arduino_cli": locate_arduino_cli(),
        "arduino_data": str(install_dir() / ARDUINO_DATA_DIR) if (install_dir() / ARDUINO_DATA_DIR).is_dir() else None,
        "cores": _installed_cores() if extracted else [],
        "bundled_cores": manifest.get("cores", []),
        "pio_core_dir": str(pio_core) if pio_core.is_dir() else None,
        "pio_platforms": _pio_platforms() if extracted else [],
        "bundled_pio_platforms": manifest.get("platforms", []),
        "pio_version": manifest.get("pio"),
        "version": manifest.get("version"),
    }

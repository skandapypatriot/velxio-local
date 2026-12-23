"""Filesystem locations for the local runtime.

One place decides where user data, bundled resources and pluggable adapters
live, so the CLI, the PyInstaller executable and the dev server agree.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path


def bundle_dir() -> Path:
    """Directory of the running code/resources.

    Under PyInstaller this is the extraction dir (``sys._MEIPASS``). In a dev
    checkout it is the repository root (two levels above ``backend/app/local``).
    """
    frozen = getattr(sys, "_MEIPASS", None)
    if frozen:
        return Path(frozen)
    return Path(__file__).resolve().parents[3]


def backend_dir() -> Path:
    frozen = getattr(sys, "_MEIPASS", None)
    if frozen:
        return Path(frozen) / "backend"
    return Path(__file__).resolve().parents[2]


def data_dir() -> Path:
    """Writable per-user data directory (SQLite DB, caches, extracted tools)."""
    explicit = os.environ.get("VELXIO_DATA_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "velxio"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "velxio"
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "velxio"


def tools_dir() -> Path:
    """Extracted/bundled toolchains (arduino-cli, cores, ESP-IDF, ccache)."""
    return data_dir() / "tools"


def adapters_dir() -> Path:
    """Drop-in directory for black-box / vendor emulator binaries and packages."""
    explicit = os.environ.get("VELXIO_ADAPTERS_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return data_dir() / "adapters"


def qemu_adapter_dir() -> Path:
    return adapters_dir() / "qemu"


def datasheet_cache_dir() -> Path:
    explicit = os.environ.get("VELXIO_DATASHEET_CACHE", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return data_dir() / "datasheets"


def libraries_dir() -> Path:
    return data_dir() / "libraries"


def db_path() -> Path:
    explicit = os.environ.get("VELXIO_DB_PATH", "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return data_dir() / "velxio.db"


def frontend_dist_dir() -> Path | None:
    """Locate the built frontend (``dist``) for the single-port server."""
    explicit = os.environ.get("VELXIO_FRONTEND_DIST", "").strip()
    candidates = []
    if explicit:
        candidates.append(Path(explicit).expanduser())
    candidates += [
        bundle_dir() / "frontend_dist",
        bundle_dir() / "frontend" / "dist",
        Path(__file__).resolve().parents[3] / "frontend" / "dist",
    ]
    for c in candidates:
        if (c / "index.html").is_file():
            return c
    return None


def ensure_dirs() -> None:
    for d in (data_dir(), tools_dir(), adapters_dir(), qemu_adapter_dir(), datasheet_cache_dir(), libraries_dir()):
        d.mkdir(parents=True, exist_ok=True)

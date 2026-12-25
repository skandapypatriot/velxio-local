"""SQLite (WAL) connection and schema for the local runtime."""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

from app.local import paths

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    is_public INTEGER NOT NULL DEFAULT 0,
    board_type TEXT NOT NULL DEFAULT 'arduino-uno',
    files_json TEXT NOT NULL DEFAULT '[]',
    file_groups_json TEXT NOT NULL DEFAULT '[]',
    code TEXT NOT NULL DEFAULT '',
    components_json TEXT NOT NULL DEFAULT '[]',
    wires_json TEXT NOT NULL DEFAULT '[]',
    boards_json TEXT NOT NULL DEFAULT '[]',
    libraries_json TEXT,
    pio_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custom_libraries (
    name TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    installed_path TEXT NOT NULL,
    uploaded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custom_chips (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_c TEXT NOT NULL DEFAULT '',
    chip_json TEXT NOT NULL DEFAULT '{}',
    wasm_base64 TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS datasheets (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    vendor TEXT,
    kind TEXT,
    category TEXT,
    url TEXT NOT NULL,
    mirror_url TEXT,
    filename TEXT,
    sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'missing',
    path TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    fetched_at TEXT,
    error TEXT
);

CREATE TABLE IF NOT EXISTS serial_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id TEXT,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""

_local = threading.local()


def connect(db_file: Path | None = None) -> sqlite3.Connection:
    path = db_file or paths.db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db(db_file: Path | None = None) -> Path:
    path = db_file or paths.db_path()
    conn = connect(path)
    try:
        conn.executescript(SCHEMA)
        # Older databases predate PlatformIO project metadata.
        cols = {row[1] for row in conn.execute("PRAGMA table_info(projects)")}
        if "pio_json" not in cols:
            conn.execute("ALTER TABLE projects ADD COLUMN pio_json TEXT")
    finally:
        conn.close()
    return path


@contextmanager
def session(db_file: Path | None = None):
    conn = connect(db_file)
    try:
        yield conn
    finally:
        conn.close()

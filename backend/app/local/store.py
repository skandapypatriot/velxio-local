"""Local persistence: projects, settings, custom libraries, chips, serial logs."""
from __future__ import annotations

import json
import re
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.local import db, paths

OWNER = "local"
VISIBILITIES = ("public", "unlisted", "private")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "project").lower()).strip("-")
    return slug or "project"


def _row_to_project(row) -> dict[str, Any]:
    d = dict(row)
    pio_meta = None
    if d.get("pio_json"):
        try:
            pio_meta = json.loads(d["pio_json"])
        except ValueError:
            pio_meta = None
    return {
        "id": d["id"],
        "name": d["name"],
        "slug": d["slug"],
        "description": d["description"],
        "is_public": bool(d["is_public"]),
        "visibility": d["visibility"],
        "board_type": d["board_type"],
        "files": json.loads(d["files_json"] or "[]"),
        "file_groups": json.loads(d["file_groups_json"] or "[]"),
        "code": d["code"],
        "components_json": d["components_json"],
        "wires_json": d["wires_json"],
        "boards_json": d["boards_json"],
        "libraries_json": d["libraries_json"],
        "pio": pio_meta,
        "owner_username": OWNER,
        "created_at": d["created_at"],
        "updated_at": d["updated_at"],
    }


def _as_text(value: Any, default: str) -> str:
    if value is None:
        return default
    if isinstance(value, str):
        return value
    return json.dumps(value)


class LocalStore:
    def __init__(self, db_file: Path | None = None):
        self.db_file = db_file
        db.init_db(db_file)

    # ── settings ──────────────────────────────────────────────────────────
    DEFAULT_SETTINGS: dict[str, Any] = {
        "ai_provider": "openai-compatible",
        "ai_base_url": "http://localhost:11434/v1",
        "ai_model": "llama3.1",
        "ai_api_key": "",
        "datasheet_mirror": "",
        "datasheet_auto_fetch": False,
        "news_enabled": False,
    }

    def get_settings(self) -> dict[str, Any]:
        data = dict(self.DEFAULT_SETTINGS)
        with db.session(self.db_file) as conn:
            for row in conn.execute("SELECT key, value FROM settings"):
                try:
                    data[row["key"]] = json.loads(row["value"])
                except Exception:
                    data[row["key"]] = row["value"]
        # Never leak the key to API listing endpoints; use get_ai_config for calls.
        return data

    def public_settings(self) -> dict[str, Any]:
        data = self.get_settings()
        if data.get("ai_api_key"):
            data["ai_api_key_set"] = True
        data["ai_api_key"] = ""
        return data

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        allowed = set(self.DEFAULT_SETTINGS)
        with db.session(self.db_file) as conn:
            for key, value in patch.items():
                if key not in allowed or key == "ai_api_key_set":
                    continue
                if key == "ai_api_key" and value == "":
                    # Empty string means "keep the stored key" unless explicitly cleared.
                    continue
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES(?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (key, json.dumps(value)),
                )
            if patch.get("clear_api_key"):
                conn.execute("DELETE FROM settings WHERE key='ai_api_key'")
        return self.public_settings()

    def get_ai_config(self) -> dict[str, Any]:
        s = self.get_settings()
        return {
            "provider": s.get("ai_provider") or "openai-compatible",
            "base_url": s.get("ai_base_url") or "http://localhost:11434/v1",
            "model": s.get("ai_model") or "llama3.1",
            "api_key": s.get("ai_api_key") or "",
        }

    # ── projects ──────────────────────────────────────────────────────────
    def list_projects(self) -> list[dict[str, Any]]:
        with db.session(self.db_file) as conn:
            rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
        return [_row_to_project(r) for r in rows]

    def get_project(self, project_id: str) -> dict[str, Any] | None:
        with db.session(self.db_file) as conn:
            row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return _row_to_project(row) if row else None

    def create_project(self, data: dict[str, Any]) -> dict[str, Any]:
        pid = uuid.uuid4().hex
        name = str(data.get("name") or "Untitled project")
        visibility = data.get("visibility") or ("public" if data.get("is_public") else "private")
        if visibility not in VISIBILITIES:
            visibility = "private"
        ts = now_iso()
        files = data.get("files") or []
        with db.session(self.db_file) as conn:
            pio_raw = data.get("pio")
            pio_json = json.dumps(pio_raw) if isinstance(pio_raw, (dict, list)) else pio_raw
            conn.execute(
                """INSERT INTO projects(
                    id,name,slug,description,visibility,is_public,board_type,files_json,
                    file_groups_json,code,components_json,wires_json,boards_json,libraries_json,
                    pio_json,created_at,updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    pid,
                    name,
                    _slugify(name),
                    data.get("description"),
                    visibility,
                    1 if visibility == "public" else 0,
                    str(data.get("board_type") or "arduino-uno"),
                    _as_text(files, "[]"),
                    _as_text(data.get("file_groups"), "[]"),
                    str(data.get("code") or (files[0].get("content", "") if files else "")),
                    _as_text(data.get("components_json"), "[]"),
                    _as_text(data.get("wires_json"), "[]"),
                    _as_text(data.get("boards_json"), "[]"),
                    data.get("libraries_json"),
                    pio_json,
                    ts,
                    ts,
                ),
            )
        return self.get_project(pid)  # type: ignore[return-value]

    def update_project(self, project_id: str, data: dict[str, Any]) -> dict[str, Any] | None:
        current = self.get_project(project_id)
        if not current:
            return None
        fields: dict[str, Any] = {}
        if "name" in data and data["name"]:
            fields["name"] = str(data["name"])
            fields["slug"] = _slugify(str(data["name"]))
        if "description" in data:
            fields["description"] = data["description"]
        visibility = data.get("visibility")
        if visibility in VISIBILITIES:
            fields["visibility"] = visibility
            fields["is_public"] = 1 if visibility == "public" else 0
        elif "is_public" in data:
            v = "public" if data["is_public"] else "private"
            fields["visibility"] = v
            fields["is_public"] = 1 if data["is_public"] else 0
        for key, col in (
            ("board_type", "board_type"),
            ("files", "files_json"),
            ("file_groups", "file_groups_json"),
            ("code", "code"),
            ("components_json", "components_json"),
            ("wires_json", "wires_json"),
            ("boards_json", "boards_json"),
            ("libraries_json", "libraries_json"),
            ("pio", "pio_json"),
        ):
            if key in data:
                if key == "pio":
                    fields[col] = json.dumps(data[key]) if isinstance(data[key], (dict, list)) else data[key]
                elif key in ("files", "file_groups") or key.endswith("_json"):
                    fields[col] = _as_text(data[key], "[]")
                else:
                    fields[col] = str(data[key])
        fields["updated_at"] = now_iso()
        sets = ", ".join(f"{c} = ?" for c in fields)
        with db.session(self.db_file) as conn:
            conn.execute(f"UPDATE projects SET {sets} WHERE id = ?", (*fields.values(), project_id))
        return self.get_project(project_id)

    def delete_project(self, project_id: str) -> bool:
        with db.session(self.db_file) as conn:
            cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
            return cur.rowcount > 0

    def duplicate_project(self, project_id: str, options: dict[str, Any] | None = None) -> dict[str, Any] | None:
        src = self.get_project(project_id)
        if not src:
            return None
        opts = options or {}
        payload = dict(src)
        payload["name"] = opts.get("name") or f"{src['name']} (copy)"
        if "visibility" in opts:
            payload["visibility"] = opts["visibility"]
        if "is_public" in opts:
            payload["is_public"] = opts["is_public"]
        return self.create_project(payload)

    # ── custom Arduino .zip libraries (unlimited size) ────────────────────
    def list_libraries(self) -> list[dict[str, Any]]:
        with db.session(self.db_file) as conn:
            rows = conn.execute("SELECT * FROM custom_libraries ORDER BY name").fetchall()
        return [dict(r) for r in rows]

    def install_library_zip(self, filename: str, blob: bytes) -> dict[str, Any]:
        safe_name = re.sub(r"[^A-Za-z0-9._ -]", "_", Path(filename).stem) or "library"
        dest = paths.libraries_dir() / safe_name
        dest.mkdir(parents=True, exist_ok=True)
        import io

        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            root = dest.resolve()
            for info in zf.infolist():
                # Reject path traversal and absolute paths.
                target = (dest / info.filename).resolve()
                if root not in target.parents and target != root:
                    raise ValueError("zip entry escapes the library directory")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, open(target, "wb") as out:
                    while True:
                        chunk = src.read(1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
        ts = now_iso()
        with db.session(self.db_file) as conn:
            conn.execute(
                "INSERT INTO custom_libraries(name, filename, size_bytes, installed_path, uploaded_at) "
                "VALUES(?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET "
                "filename=excluded.filename, size_bytes=excluded.size_bytes, "
                "installed_path=excluded.installed_path, uploaded_at=excluded.uploaded_at",
                (safe_name, filename, len(blob), str(dest), ts),
            )
        return {
            "name": safe_name,
            "filename": filename,
            "size_bytes": len(blob),
            "installed_path": str(dest),
            "uploaded_at": ts,
        }

    def delete_library(self, name: str) -> bool:
        import shutil

        safe_name = re.sub(r"[^A-Za-z0-9._ -]", "_", name)
        dest = paths.libraries_dir() / safe_name
        if dest.is_dir():
            shutil.rmtree(dest, ignore_errors=True)
        with db.session(self.db_file) as conn:
            cur = conn.execute("DELETE FROM custom_libraries WHERE name = ?", (safe_name,))
            return cur.rowcount > 0

    # ── custom chips (C/WASM persistence) ─────────────────────────────────
    def list_chips(self) -> list[dict[str, Any]]:
        with db.session(self.db_file) as conn:
            rows = conn.execute("SELECT * FROM custom_chips ORDER BY updated_at DESC").fetchall()
        return [dict(r) for r in rows]

    def save_chip(self, chip: dict[str, Any]) -> dict[str, Any]:
        cid = str(chip.get("id") or uuid.uuid4().hex)
        ts = now_iso()
        override = chip.get("id") is not None
        with db.session(self.db_file) as conn:
            if override:
                conn.execute(
                    "INSERT INTO custom_chips(id,name,source_c,chip_json,wasm_base64,image,updated_at) "
                    "VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, "
                    "source_c=excluded.source_c, chip_json=excluded.chip_json, "
                    "wasm_base64=excluded.wasm_base64, image=excluded.image, updated_at=excluded.updated_at",
                    (
                        cid,
                        str(chip.get("name") or "Custom chip"),
                        str(chip.get("source_c") or ""),
                        _as_text(chip.get("chip_json"), "{}"),
                        str(chip.get("wasm_base64") or ""),
                        str(chip.get("image") or ""),
                        ts,
                    ),
                )
            else:
                conn.execute(
                    "INSERT INTO custom_chips(id,name,source_c,chip_json,wasm_base64,image,updated_at) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (
                        cid,
                        str(chip.get("name") or "Custom chip"),
                        str(chip.get("source_c") or ""),
                        _as_text(chip.get("chip_json"), "{}"),
                        str(chip.get("wasm_base64") or ""),
                        str(chip.get("image") or ""),
                        ts,
                    ),
                )
        with db.session(self.db_file) as conn:
            row = conn.execute("SELECT * FROM custom_chips WHERE id = ?", (cid,)).fetchone()
        return dict(row)

    def get_chip(self, chip_id: str) -> dict[str, Any] | None:
        with db.session(self.db_file) as conn:
            row = conn.execute("SELECT * FROM custom_chips WHERE id = ?", (chip_id,)).fetchone()
        return dict(row) if row else None

    def delete_chip(self, chip_id: str) -> bool:
        with db.session(self.db_file) as conn:
            cur = conn.execute("DELETE FROM custom_chips WHERE id = ?", (chip_id,))
            return cur.rowcount > 0

    # ── serial logs ───────────────────────────────────────────────────────
    def add_serial_log(self, board_id: str | None, text: str) -> dict[str, Any]:
        ts = now_iso()
        with db.session(self.db_file) as conn:
            cur = conn.execute(
                "INSERT INTO serial_logs(board_id, text, created_at) VALUES(?,?,?)",
                (board_id, text, ts),
            )
            log_id = cur.lastrowid
        return {"id": log_id, "board_id": board_id, "text": text, "created_at": ts}

    def list_serial_logs(self, limit: int = 200, board_id: str | None = None) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 2000))
        with db.session(self.db_file) as conn:
            if board_id:
                rows = conn.execute(
                    "SELECT * FROM serial_logs WHERE board_id = ? ORDER BY id DESC LIMIT ?",
                    (board_id, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM serial_logs ORDER BY id DESC LIMIT ?", (limit,)
                ).fetchall()
        return [dict(r) for r in reversed(rows)]


_default: LocalStore | None = None


def get_store() -> LocalStore:
    global _default
    if _default is None or getattr(_default, "_db_file_override", None) != paths.db_path():
        _default = LocalStore()
        try:
            _default._db_file_override = paths.db_path()  # type: ignore[attr-defined]
        except Exception:
            pass
    return _default

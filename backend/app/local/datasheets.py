"""Datasheet and document downloader / indexer.

- Reads the bundled manifest (``datasheets_manifest.json``) plus an optional
  user manifest (``<cache_dir>/manifest.local.json``).
- Resolves an entry by id or by a component id on the canvas.
- Downloads with checksum verification, caches on disk, and records the state
  in SQLite. Reuses the cache offline.
- Supports a mirror base URL override from settings.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from app.local import db, paths
from app.local.store import LocalStore, get_store, now_iso

MANIFEST_FILE = Path(__file__).with_name("datasheets_manifest.json")
MAX_BYTES = 256 * 1024 * 1024  # safety valve, not a paywall limit


class DatasheetError(Exception):
    pass


class DatasheetService:
    def __init__(self, store: LocalStore | None = None, cache_dir: Path | None = None):
        self.store = store or get_store()
        self.cache_dir = cache_dir or paths.datasheet_cache_dir()
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        db.init_db(self.store.db_file)

    # ── manifest ──────────────────────────────────────────────────────────
    def manifest(self) -> list[dict[str, Any]]:
        docs: dict[str, dict[str, Any]] = {}
        for raw in json.loads(MANIFEST_FILE.read_text(encoding="utf-8")).get("documents", []):
            docs[raw["id"]] = dict(raw)
        local = self.cache_dir / "manifest.local.json"
        if local.is_file():
            try:
                for raw in json.loads(local.read_text(encoding="utf-8")).get("documents", []):
                    if raw.get("id") in docs:
                        docs[raw["id"]].update(raw)
                    else:
                        docs[raw["id"]] = dict(raw)
            except Exception:
                pass
        for doc in docs.values():
            doc.setdefault("mirrors", [])
            doc.setdefault("component_ids", [])
            doc.setdefault("sha256", None)
            doc.setdefault("filename", f"{doc['id']}.pdf")
        return list(docs.values())

    def get_entry(self, doc_id: str) -> dict[str, Any] | None:
        for doc in self.manifest():
            if doc["id"] == doc_id:
                return doc
        return None

    def lookup_for_components(self, component_ids: list[str]) -> list[dict[str, Any]]:
        wanted = {c.lower() for c in component_ids}
        out = []
        for doc in self.manifest():
            ids = {i.lower() for i in doc.get("component_ids", [])}
            if wanted & ids:
                out.append(doc)
        return out

    def list_docs(self, query: str = "") -> list[dict[str, Any]]:
        q = (query or "").strip().lower()
        rows = {r["id"]: dict(r) for r in self._db_rows()}
        out = []
        for doc in self.manifest():
            haystack = " ".join(
                [doc["id"], doc.get("title", ""), doc.get("vendor", ""), " ".join(doc.get("component_ids", []))]
            ).lower()
            if q and q not in haystack:
                continue
            row = rows.get(doc["id"]) or {}
            item = dict(doc)
            item.update(
                {
                    "status": row.get("status", "missing"),
                    "cached": bool(row.get("path") and Path(row["path"]).is_file()),
                    "stored_sha256": row.get("sha256"),
                    "size_bytes": row.get("size_bytes", 0),
                    "fetched_at": row.get("fetched_at"),
                    "error": row.get("error"),
                    "path": row.get("path"),
                }
            )
            out.append(item)
        return out

    def _db_rows(self) -> list[Any]:
        with db.session(self.store.db_file) as conn:
            return conn.execute("SELECT * FROM datasheets").fetchall()

    def status(self, doc_id: str) -> dict[str, Any]:
        entry = self.get_entry(doc_id)
        if not entry:
            raise DatasheetError(f"unknown datasheet: {doc_id}")
        with db.session(self.store.db_file) as conn:
            row = conn.execute("SELECT * FROM datasheets WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            return {**entry, "status": "missing", "cached": False}
        data = dict(row)
        data["cached"] = bool(data.get("path") and Path(data["path"]).is_file())
        return {**entry, **data}

    # ── URL resolution ────────────────────────────────────────────────────
    def resolve_urls(self, entry: dict[str, Any]) -> list[str]:
        urls: list[str] = []
        mirror = str(self.store.get_settings().get("datasheet_mirror") or "").strip()
        if mirror:
            fname = entry.get("filename") or f"{entry['id']}.pdf"
            urls.append(mirror.rstrip("/") + "/" + fname)
            urls.append(mirror.rstrip("/") + "/" + entry["id"])
        urls.append(entry["url"])
        urls.extend(entry.get("mirrors") or [])
        # Deduplicate, keep order.
        seen = set()
        out = []
        for u in urls:
            if u and u not in seen:
                seen.add(u)
                out.append(u)
        return out

    @staticmethod
    def _sha256_file(path: Path) -> str:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        return h.hexdigest()

    @staticmethod
    def _filename_for(url: str, entry: dict[str, Any]) -> str:
        parsed = urlparse(url)
        name = Path(parsed.path).name
        if name and Path(name).suffix:
            return name
        return entry.get("filename") or f"{entry['id']}.pdf"

    def _record(self, entry: dict[str, Any], **fields: Any) -> None:
        cur = self.status(entry["id"])
        base = {
            "id": entry["id"],
            "title": entry.get("title", entry["id"]),
            "vendor": entry.get("vendor"),
            "kind": entry.get("kind"),
            "category": entry.get("category"),
            "url": entry.get("url", ""),
            "mirror_url": None,
            "filename": entry.get("filename"),
            "sha256": None,
            "status": "missing",
            "path": None,
            "size_bytes": 0,
            "fetched_at": None,
            "error": None,
        }
        for k in base:
            if cur.get(k) not in (None, ""):
                base[k] = cur[k]
        base.update(fields)
        with db.session(self.store.db_file) as conn:
            conn.execute(
                """INSERT INTO datasheets(id,title,vendor,kind,category,url,mirror_url,filename,sha256,status,path,size_bytes,fetched_at,error)
                VALUES(:id,:title,:vendor,:kind,:category,:url,:mirror_url,:filename,:sha256,:status,:path,:size_bytes,:fetched_at,:error)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title, vendor=excluded.vendor, kind=excluded.kind,
                category=excluded.category, url=excluded.url, mirror_url=excluded.mirror_url,
                filename=excluded.filename, sha256=excluded.sha256, status=excluded.status,
                path=excluded.path, size_bytes=excluded.size_bytes, fetched_at=excluded.fetched_at,
                error=excluded.error""",
                base,
            )

    def cached_path(self, doc_id: str) -> Path | None:
        entry = self.get_entry(doc_id)
        if not entry:
            return None
        row = self.status(doc_id)
        candidates = []
        if row.get("path"):
            candidates.append(Path(row["path"]))
        candidates.append(self.cache_dir / (entry.get("filename") or f"{doc_id}.pdf"))
        candidates.append(self.cache_dir / f"{doc_id}.pdf")
        for c in candidates:
            if c.is_file():
                return c
        return None

    # ── fetch / verify ────────────────────────────────────────────────────
    def fetch(self, doc_id: str, force: bool = False, client: httpx.Client | None = None) -> dict[str, Any]:
        entry = self.get_entry(doc_id)
        if not entry:
            raise DatasheetError(f"unknown datasheet: {doc_id}")
        state = self.status(doc_id)
        pinned = (entry.get("sha256") or "").lower() or None

        if not force and state.get("cached"):
            path = self.cached_path(doc_id)
            if path:
                digest = self._sha256_file(path)
                if (pinned and digest == pinned) or (not pinned and (not state.get("sha256") or digest == state["sha256"])):
                    self._record(entry, status="cached", path=str(path), sha256=digest, size_bytes=path.stat().st_size, error=None)
                    return self.status(doc_id)
                # Stored checksum mismatch: fall through and re-download.

        errors: list[str] = []
        own_client = client is None
        cli = client or httpx.Client(follow_redirects=True, timeout=60.0)
        try:
            for url in self.resolve_urls(entry):
                tmp = self.cache_dir / f".{doc_id}.download"
                try:
                    self._download(cli, url, tmp)
                    digest = self._sha256_file(tmp)
                    if pinned and digest != pinned:
                        raise DatasheetError(
                            f"checksum mismatch for {doc_id}: expected {pinned}, got {digest}"
                        )
                    final_name = self._filename_for(url, entry)
                    if not Path(final_name).suffix:
                        final_name += ".pdf"
                    dest = self.cache_dir / final_name
                    os.replace(tmp, dest)
                    self._record(
                        entry,
                        status="cached",
                        path=str(dest),
                        filename=final_name,
                        mirror_url=url if url != entry.get("url") else None,
                        sha256=digest,
                        size_bytes=dest.stat().st_size,
                        fetched_at=now_iso(),
                        error=None,
                    )
                    return self.status(doc_id)
                except Exception as exc:  # try the next mirror / fallback
                    errors.append(f"{url}: {exc}")
                    try:
                        if tmp.exists():
                            tmp.unlink()
                    except OSError:
                        pass
        finally:
            if own_client:
                cli.close()
        message = "; ".join(errors) or "no download URL configured"
        self._record(entry, status="error", error=message)
        raise DatasheetError(message)

    def _download(self, client: httpx.Client, url: str, dest: Path) -> None:
        parsed = urlparse(url)
        if parsed.scheme == "file":
            src = Path(parsed.path)
            if not src.is_file():
                raise DatasheetError("file not found")
            with open(src, "rb") as f, open(dest, "wb") as out:
                out.write(f.read(MAX_BYTES + 1) if False else f.read())
            if dest.stat().st_size > MAX_BYTES:
                raise DatasheetError("file larger than 256 MB safety limit")
            return
        if parsed.scheme in ("",):
            src = Path(url)
            if src.is_file():
                with open(src, "rb") as f, open(dest, "wb") as out:
                    total = 0
                    for chunk in iter(lambda: f.read(1024 * 1024), b""):
                        total += len(chunk)
                        if total > MAX_BYTES:
                            raise DatasheetError("file larger than 256 MB safety limit")
                        out.write(chunk)
                return
            raise DatasheetError("not a file path")
        with client.stream("GET", url) as resp:
            resp.raise_for_status()
            total = 0
            with open(dest, "wb") as out:
                for chunk in resp.iter_bytes():
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise DatasheetError("file larger than 256 MB safety limit")
                    out.write(chunk)
        if dest.stat().st_size == 0:
            raise DatasheetError("empty response")

    def verify(self, doc_id: str | None = None) -> list[dict[str, Any]]:
        docs = [self.get_entry(doc_id)] if doc_id else self.manifest()
        results = []
        for entry in docs:
            if not entry:
                continue
            path = self.cached_path(entry["id"])
            if not path:
                results.append({"id": entry["id"], "valid": False, "reason": "not cached"})
                continue
            digest = self._sha256_file(path)
            state = self.status(entry["id"])
            expected = (entry.get("sha256") or state.get("sha256") or "").lower()
            ok = bool(expected) and digest == expected
            if state.get("path") == str(path):
                self._record(entry, sha256=digest if not expected else expected,
                             status="cached" if ok else "corrupt",
                             error=None if ok else f"checksum mismatch: expected {expected}, got {digest}")
            results.append({"id": entry["id"], "valid": ok, "sha256": digest, "expected": expected, "path": str(path)})
        return results

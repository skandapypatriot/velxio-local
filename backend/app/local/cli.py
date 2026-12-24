"""Velxio local CLI / single-port launcher.

Usage:
    velxio [serve] [--host 127.0.0.1] [--port 3080] [--no-browser]
        (no arguments starts the backend + frontend and opens the browser)
    velxio status
    velxio adapters
    velxio datasheet list [--query TEXT]
    velxio datasheet fetch <id> | --components id1,id2 | --all
    velxio datasheet verify
    velxio bom <components.json> [-o out.csv]
    velxio compile <sketch.ino> [--board arduino:avr:uno] [-o out]
    velxio mcp            (stdio MCP server)
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading
import time
import webbrowser
from pathlib import Path


def _ensure_path() -> None:
    backend = Path(__file__).resolve().parents[2]
    if str(backend) not in sys.path and not getattr(sys, "_MEIPASS", None):
        sys.path.insert(0, str(backend))


_ensure_path()


def _browser_url(host: str, port: int) -> str:
    """URL the browser opens; a wildcard bind address is not reachable."""
    shown = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    return f"http://{shown}:{port}/editor"


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from app.local import paths, toolchains
    from app.local.local_app import mount_frontend

    paths.ensure_dirs()
    if toolchains.bundle_path() is not None and not toolchains.is_extracted():
        print("[velxio] first run: extracting bundled toolchains (AVR, RP2040, ESP32)...")
    info = toolchains.configure_env()
    if info.get("extracted"):
        print(f"[velxio] bundled toolchains: {', '.join(info.get('cores') or [])}")

    from app.main import app

    mounted = mount_frontend(app)
    if not mounted:
        print("[velxio] warning: frontend dist not found; serving API only", file=sys.stderr)
    url = f"http://{args.host}:{args.port}"
    open_url = _browser_url(args.host, args.port)
    print(f"[velxio] local server: {url}")
    print(f"[velxio] open in browser: {open_url}")
    print(f"[velxio] data dir: {paths.data_dir()}")
    no_browser = args.no_browser or args.headless or os.environ.get("VELXIO_NO_BROWSER", "") not in ("", "0", "false", "False")
    if not no_browser:
        def _open() -> None:
            for _ in range(600):
                time.sleep(0.1)
                try:
                    import socket

                    with socket.create_connection((args.host if args.host not in ("0.0.0.0", "::") else "127.0.0.1", args.port), timeout=0.2):
                        break
                except OSError:
                    continue
            try:
                webbrowser.open(open_url)
            except Exception:
                pass

        threading.Thread(target=_open, daemon=True).start()
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


def cmd_status(_args: argparse.Namespace) -> int:
    from app.local import adapters, paths
    from app.local.datasheets import DatasheetService
    from app.local.store import get_store

    from app.local import toolchains

    store = get_store()
    ds = DatasheetService(store)
    info = {
        "version": "3.0.0-local",
        "unlocked": True,
        "data_dir": str(paths.data_dir()),
        "db_path": str(paths.db_path()),
        "projects": len(store.list_projects()),
        "chips": len(store.list_chips()),
        "libraries": len(store.list_libraries()),
        "datasheets_cached": sum(1 for d in ds.list_docs() if d["cached"]),
        "datasheets_total": len(ds.list_docs()),
        "adapters": adapters.detect(),
        "toolchains": toolchains.status(),
    }
    print(json.dumps(info, indent=2))
    return 0


def cmd_adapters(_args: argparse.Namespace) -> int:
    from app.local import adapters

    print(json.dumps(adapters.detect(), indent=2))
    return 0


def cmd_datasheet(args: argparse.Namespace) -> int:
    from app.local.datasheets import DatasheetError, DatasheetService

    ds = DatasheetService()
    if args.ds_cmd == "list":
        for d in ds.list_docs(args.query or ""):
            flag = "cached" if d["cached"] else "missing"
            print(f"{d['id']:16} {flag:8} {d['title']}  [{d['vendor']}]")
        return 0
    if args.ds_cmd == "fetch":
        ids: list[str] = []
        if args.ids:
            ids = args.ids
        elif args.components:
            wanted = [c.strip() for c in args.components.split(",") if c.strip()]
            ids = [d["id"] for d in ds.lookup_for_components(wanted)]
        elif args.all:
            ids = [d["id"] for d in ds.list_docs()]
        if not ids:
            print("no datasheets selected", file=sys.stderr)
            return 2
        failures = 0
        for doc_id in ids:
            try:
                r = ds.fetch(doc_id, force=args.force)
                print(f"ok   {doc_id} -> {r.get('path')} sha256={r.get('sha256')}")
            except DatasheetError as exc:
                failures += 1
                print(f"fail {doc_id}: {exc}", file=sys.stderr)
        return 1 if failures else 0
    if args.ds_cmd == "verify":
        results = ds.verify(args.ids[0] if args.ids else None)
        bad = [r for r in results if not r["valid"]]
        for r in results:
            print(f"{'OK  ' if r['valid'] else 'FAIL'} {r['id']} {r.get('reason', r.get('sha256', ''))}")
        return 1 if bad else 0
    return 2


def cmd_bom(args: argparse.Namespace) -> int:
    from app.local.exports import components_to_bom_csv

    raw = json.loads(Path(args.file).read_text(encoding="utf-8"))
    components = raw.get("components") if isinstance(raw, dict) else raw
    metadata = raw.get("metadata") if isinstance(raw, dict) else None
    csv_text = components_to_bom_csv(components, metadata)
    if args.output:
        Path(args.output).write_text(csv_text, encoding="utf-8")
        print(f"wrote {args.output}")
    else:
        print(csv_text, end="")
    return 0


def cmd_compile(args: argparse.Namespace) -> int:
    from app.local import toolchains

    toolchains.configure_env()
    from app.services.arduino_cli import ArduinoCLIService

    src = Path(args.file)
    if not src.is_file():
        print(f"file not found: {src}", file=sys.stderr)
        return 2
    files = [{"name": src.name, "content": src.read_text(encoding="utf-8", errors="replace")}]
    parent = src.parent
    for extra in parent.iterdir():
        if extra.is_file() and extra.suffix in (".h", ".hpp", ".c", ".cpp") and extra.name != src.name:
            files.append({"name": extra.name, "content": extra.read_text(encoding="utf-8", errors="replace")})
    result = asyncio.run(ArduinoCLIService().compile(files, args.board))
    ok = bool(result.get("success"))
    if not ok:
        print(result.get("error") or result.get("stderr") or "compile failed", file=sys.stderr)
        print(result.get("stdout") or "", file=sys.stderr)
        return 1
    payload = result.get("hex_content") or result.get("binary_content") or ""
    if args.output:
        Path(args.output).write_text(payload, encoding="utf-8")
        print(f"compiled ok -> {args.output}")
    else:
        print(json.dumps({k: result.get(k) for k in ("success", "hex_content", "binary_content", "binary_type", "stdout", "stderr")}, indent=2))
    return 0


def cmd_mcp(_args: argparse.Namespace) -> int:
    from app.mcp.server import mcp

    mcp.run(transport="stdio")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="velxio", description="Velxio local unlocked runtime")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("serve", help="Start the API + frontend on one local port")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=3080)
    s.add_argument("--no-browser", action="store_true")
    s.add_argument("--headless", action="store_true")
    s.set_defaults(func=cmd_serve)

    s = sub.add_parser("status", help="Show local runtime status")
    s.set_defaults(func=cmd_status)

    s = sub.add_parser("adapters", help="Show emulator adapter availability")
    s.set_defaults(func=cmd_adapters)

    s = sub.add_parser("datasheet", help="List, fetch or verify datasheets")
    ds = s.add_subparsers(dest="ds_cmd", required=True)
    d = ds.add_parser("list")
    d.add_argument("--query", default="")
    d.set_defaults(func=cmd_datasheet)
    d = ds.add_parser("fetch")
    d.add_argument("ids", nargs="*")
    d.add_argument("--components", default="")
    d.add_argument("--all", action="store_true")
    d.add_argument("--force", action="store_true")
    d.set_defaults(func=cmd_datasheet)
    d = ds.add_parser("verify")
    d.add_argument("ids", nargs="*")
    d.set_defaults(func=cmd_datasheet)

    s = sub.add_parser("bom", help="Build a CSV BOM from a components JSON file")
    s.add_argument("file")
    s.add_argument("-o", "--output")
    s.set_defaults(func=cmd_bom)

    s = sub.add_parser("compile", help="Compile a sketch headlessly")
    s.add_argument("file")
    s.add_argument("--board", default="arduino:avr:uno")
    s.add_argument("-o", "--output")
    s.set_defaults(func=cmd_compile)

    s = sub.add_parser("mcp", help="Run the local MCP server (stdio)")
    s.set_defaults(func=cmd_mcp)
    return p


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    known = {"serve", "status", "adapters", "datasheet", "bom", "compile", "mcp"}
    if not argv:
        # No arguments: start the single-port server and open the browser.
        argv = ["serve"]
    elif argv[0] not in known and argv[0] not in ("-h", "--help") and argv[0].startswith("-"):
        # `velxio --port 3080` is shorthand for `velxio serve --port 3080`.
        argv = ["serve", *argv]
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    raise SystemExit(main())

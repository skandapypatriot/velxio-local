"""HTTP routes for the local runtime, mounted under ``/api/local``."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response

from app.local import adapters, paths, pio, toolchains
from app.local.ai import AIError, AIService
from app.local.datasheets import DatasheetError, DatasheetService
from app.local.exports import components_to_bom_csv
from app.local.store import get_store

router = APIRouter()


def _not_found(what: str) -> HTTPException:
    return HTTPException(status_code=404, detail=f"{what} not found")


# ── status ────────────────────────────────────────────────────────────────────
@router.get("/status")
def local_status() -> dict[str, Any]:
    store = get_store()
    info = adapters.detect()
    ds = DatasheetService(store)
    cached = sum(1 for d in ds.list_docs() if d["cached"])
    return {
        "mode": "local",
        "unlocked": True,
        "version": "3.0.0-local",
        "db_path": str(paths.db_path()),
        "data_dir": str(paths.data_dir()),
        "projects": len(store.list_projects()),
        "chips": len(store.list_chips()),
        "libraries": len(store.list_libraries()),
        "datasheets_cached": cached,
        "datasheets_total": len(ds.list_docs()),
        "adapters": info,
        "toolchains": toolchains.status(),
        "pio": pio.status(),
    }


# ── projects ──────────────────────────────────────────────────────────────────
@router.get("/projects")
def list_projects() -> list[dict[str, Any]]:
    return get_store().list_projects()


@router.post("/projects")
def create_project(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return get_store().create_project(payload)


@router.get("/projects/{project_id}")
def get_project(project_id: str) -> dict[str, Any]:
    proj = get_store().get_project(project_id)
    if not proj:
        raise _not_found("project")
    return proj


@router.put("/projects/{project_id}")
def update_project(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proj = get_store().update_project(project_id, payload)
    if not proj:
        raise _not_found("project")
    return proj


@router.delete("/projects/{project_id}")
def delete_project(project_id: str) -> dict[str, Any]:
    if not get_store().delete_project(project_id):
        raise _not_found("project")
    return {"success": True}


@router.post("/projects/{project_id}/duplicate")
def duplicate_project(project_id: str, payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    proj = get_store().duplicate_project(project_id, payload)
    if not proj:
        raise _not_found("project")
    return proj


# ── custom libraries (.zip, unlimited size) ───────────────────────────────────
@router.get("/libraries/custom")
def list_custom_libraries() -> list[dict[str, Any]]:
    return get_store().list_libraries()


@router.post("/libraries/custom")
async def upload_custom_library(request: Request, name: str = Query("library.zip")) -> dict[str, Any]:
    """Accept a raw ``application/zip`` body. No size cap is enforced here."""
    blob = await request.body()
    if not blob:
        raise HTTPException(status_code=400, detail="empty upload")
    if not blob[:2] == b"PK":
        raise HTTPException(status_code=400, detail="not a .zip file")
    try:
        return get_store().install_library_zip(name, blob)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"invalid zip: {exc}") from exc


@router.delete("/libraries/custom/{name}")
def delete_custom_library(name: str) -> dict[str, Any]:
    if not get_store().delete_library(name):
        raise _not_found("library")
    return {"success": True}


# ── custom chips (C/WASM persistence) ─────────────────────────────────────────
@router.get("/chips")
def list_chips() -> list[dict[str, Any]]:
    return get_store().list_chips()


@router.post("/chips")
def save_chip(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return get_store().save_chip(payload)


@router.get("/chips/{chip_id}")
def get_chip(chip_id: str) -> dict[str, Any]:
    chip = get_store().get_chip(chip_id)
    if not chip:
        raise _not_found("chip")
    return chip


@router.delete("/chips/{chip_id}")
def delete_chip(chip_id: str) -> dict[str, Any]:
    if not get_store().delete_chip(chip_id):
        raise _not_found("chip")
    return {"success": True}


# ── settings ──────────────────────────────────────────────────────────────────
@router.get("/settings")
def get_settings() -> dict[str, Any]:
    return get_store().public_settings()


@router.put("/settings")
def put_settings(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return get_store().update_settings(payload)


# ── datasheets ────────────────────────────────────────────────────────────────
@router.get("/datasheets")
def list_datasheets(
    q: str = "",
    component_id: str | None = None,
) -> list[dict[str, Any]]:
    ds = DatasheetService()
    if component_id:
        return ds.lookup_for_components([component_id])
    return ds.list_docs(q)


@router.post("/datasheets/verify")
def verify_datasheets() -> list[dict[str, Any]]:
    return DatasheetService().verify()


@router.post("/datasheets/fetch-components")
def fetch_for_components(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Fetch datasheets for every component id in the canvas payload."""
    ids = payload.get("component_ids") or []
    ds = DatasheetService()
    entries = ds.lookup_for_components([str(i) for i in ids])
    results = []
    for entry in entries:
        try:
            results.append(ds.fetch(entry["id"]))
        except DatasheetError as exc:
            results.append({"id": entry["id"], "status": "error", "error": str(exc)})
    return {"matched": len(entries), "results": results}


@router.post("/datasheets/{doc_id}/fetch")
def fetch_datasheet(doc_id: str, force: bool = False) -> dict[str, Any]:
    try:
        return DatasheetService().fetch(doc_id, force=force)
    except DatasheetError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/datasheets/{doc_id}/status")
def datasheet_status(doc_id: str) -> dict[str, Any]:
    try:
        return DatasheetService().status(doc_id)
    except DatasheetError as exc:
        raise _not_found(str(exc)) from exc


@router.get("/datasheets/{doc_id}/file")
def datasheet_file(doc_id: str, download: bool = False):
    ds = DatasheetService()
    path = ds.cached_path(doc_id)
    if not path:
        try:
            ds.fetch(doc_id)
            path = ds.cached_path(doc_id)
        except DatasheetError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    if not path:
        raise _not_found("datasheet file")
    media = "application/pdf" if path.suffix.lower() == ".pdf" else "application/octet-stream"
    return FileResponse(
        str(path),
        media_type=media,
        filename=path.name if download else None,
        content_disposition_type="attachment" if download else "inline",
    )


# ── AI (BYOK) ─────────────────────────────────────────────────────────────────
@router.get("/ai/status")
def ai_status() -> dict[str, Any]:
    return AIService().status()


@router.get("/ai/models")
def ai_models() -> dict[str, Any]:
    try:
        return {"models": AIService().list_models()}
    except AIError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/ai/chat")
def ai_chat(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    messages = payload.get("messages")
    system = payload.get("system")
    if not isinstance(messages, list) or not messages:
        raise HTTPException(status_code=400, detail="messages must be a non-empty list")
    try:
        return AIService().chat(messages, system=system)
    except AIError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


# ── exports ───────────────────────────────────────────────────────────────────
@router.post("/export/bom")
def export_bom(payload: dict[str, Any] = Body(...)):
    csv_text = components_to_bom_csv(payload.get("components") or [], payload.get("metadata") or {})
    fmt = str(payload.get("format") or "csv").lower()
    if fmt == "json":
        return JSONResponse({"csv": csv_text})
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="velxio-bom.csv"'},
    )


# ── serial logs ───────────────────────────────────────────────────────────────
@router.get("/serial-logs")
def get_serial_logs(limit: int = 200, board_id: str | None = None) -> list[dict[str, Any]]:
    return get_store().list_serial_logs(limit=limit, board_id=board_id)


@router.post("/serial-logs")
def add_serial_log(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return get_store().add_serial_log(payload.get("board_id"), str(payload.get("text") or ""))


# ── PlatformIO projects ───────────────────────────────────────────────────────
@router.get("/pio/status")
def pio_status() -> dict[str, Any]:
    return pio.status()


@router.post("/pio/import")
async def pio_import(
    request: Request,
    env: str | None = Query(None),
    name: str | None = Query(None),
    save: bool = Query(True),
) -> dict[str, Any]:
    """Import a PlatformIO project.

    Accepted bodies:
      * JSON ``{ "path": "C:/code/my-project", "env": "esp32dev", "name": "...", "save": true }``
        — a folder on this computer (the one open in VS Code); compiled in place.
      * JSON ``{ "files": [{"name": "platformio.ini", "content": "..."}, ...] }``
        — written to a managed folder under the Velxio data dir.
      * a raw ``application/zip`` body — extracted under the data dir.
    """
    ctype = (request.headers.get("content-type") or "").lower()
    if "application/zip" in ctype or "application/octet-stream" in ctype:
        blob = await request.body()
        if not blob[:2] == b"PK":
            raise HTTPException(status_code=400, detail="not a .zip file")
        result = pio.import_project_zip(blob, env=env, name=name)
    else:
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="expected JSON or a zip body") from exc
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="expected a JSON object")
        env = env or payload.get("env")
        name = name or payload.get("name")
        if payload.get("save") is False:
            save = False
        if payload.get("path"):
            result = pio.import_project_dir(str(payload["path"]), env=env, name=name)
        elif isinstance(payload.get("files"), list):
            result = pio.materialize_files(payload["files"], env=env, name=name)
        else:
            raise HTTPException(status_code=400, detail="provide 'path', 'files' or a zip body")
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error") or "import failed")
    if save:
        result["project"] = get_store().create_project(
            {
                "name": result["name"],
                "visibility": "private",
                "board_type": result["board_type"],
                "files": result["files"],
                "file_groups": result["file_groups"],
                "code": result["files"][0]["content"] if result["files"] else "",
                "components_json": result["components"],
                "wires_json": result["wires"],
                "boards_json": result["boards"],
                "pio": result["pio"],
            }
        )
    return result


@router.post("/pio/compile")
def pio_compile(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Compile a PlatformIO project folder or a saved local project."""
    env = payload.get("env")
    force = bool(payload.get("force"))
    for_hardware = bool(payload.get("for_hardware"))
    if payload.get("project_id"):
        proj = get_store().get_project(str(payload["project_id"]))
        if not proj:
            raise _not_found("project")
        meta = proj.get("pio") or {}
        directory = payload.get("path") or meta.get("dir")
        env = env or meta.get("env")
        if not directory:
            raise HTTPException(status_code=400, detail="project has no PlatformIO folder; pass 'path'")
        return pio.compile_project(directory, env=env, force=force, for_hardware=for_hardware)
    if payload.get("path"):
        return pio.compile_project(str(payload["path"]), env=env, force=force, for_hardware=for_hardware)
    if isinstance(payload.get("files"), list):
        return pio.compile_with_ini_files(payload["files"], env=env, force=force, for_hardware=for_hardware)
    raise HTTPException(status_code=400, detail="provide 'project_id', 'path' or 'files'")


# ── adapters ──────────────────────────────────────────────────────────────────
@router.get("/adapters")
def get_adapters() -> dict[str, Any]:
    return adapters.detect()

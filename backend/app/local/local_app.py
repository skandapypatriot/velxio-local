"""Single-port server helpers: mount local routes, serve the built SPA."""
from __future__ import annotations

import logging
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.local import adapters, paths
from app.local import routes as local_routes
from app.local.db import init_db

logger = logging.getLogger(__name__)


def register_local(app: FastAPI) -> None:
    """Attach the local routes and prepare the local runtime."""
    paths.ensure_dirs()
    init_db()
    adapters.configure()
    app.include_router(local_routes.router, prefix="/api/local", tags=["local"])
    logger.info("[local] data dir: %s", paths.data_dir())


def mount_frontend(app: FastAPI, dist_dir: Path | None = None) -> bool:
    """Serve the built SPA from the same port as the API (single-exe mode)."""
    dist = dist_dir or paths.frontend_dist_dir()
    if not dist or not (dist / "index.html").is_file():
        return False
    assets = dist / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

    index_file = dist / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        if full_path.startswith("api/") or full_path == "api":
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        candidate = (dist / full_path).resolve()
        try:
            if full_path and candidate.is_file() and dist.resolve() in candidate.parents:
                return FileResponse(str(candidate))
        except OSError:
            pass
        return FileResponse(str(index_file))

    return True

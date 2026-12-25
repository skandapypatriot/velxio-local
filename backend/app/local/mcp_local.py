"""Local MCP tools: projects, canvas inspection/wiring, code edits, builds,
datasheet lookup/fetch, serial logs and adapters.

Registered onto the existing ``app.mcp.server.mcp`` instance so the stdio and
SSE transports both expose them.
"""
from __future__ import annotations

from typing import Annotated, Any

from app.local import adapters
from app.local.datasheets import DatasheetError, DatasheetService
from app.local.exports import components_to_bom_csv
from app.local.store import get_store


def register_local_mcp(mcp) -> None:
    @mcp.tool()
    def local_status() -> dict[str, Any]:
        """Report the local runtime status: data dir, SQLite, adapters, counts."""
        store = get_store()
        return {
            "mode": "local",
            "unlocked": True,
            "data_dir": str(store.db_file.parent),
            "projects": len(store.list_projects()),
            "adapters": adapters.detect(),
        }

    @mcp.tool()
    def list_adapters() -> dict[str, Any]:
        """List availability of optional emulator adapters (ESP32/STM32/Pi) and toolchains."""
        return adapters.detect()

    # ── projects ──────────────────────────────────────────────────────────
    @mcp.tool()
    def save_project(
        name: Annotated[str, "Project name."],
        components: Annotated[list[dict[str, Any]], "Canvas components."] = [],
        wires: Annotated[list[dict[str, Any]], "Canvas wires."] = [],
        files: Annotated[list[dict[str, str]], "Sketch source files."] = [],
        board_type: Annotated[str, "Board id."] = "arduino-uno",
        visibility: Annotated[str, "public | unlisted | private."] = "private",
        project_id: Annotated[str | None, "Update this project id when given."] = None,
    ) -> dict[str, Any]:
        """Create or update a local project in SQLite."""
        store = get_store()
        payload = {
            "name": name,
            "visibility": visibility,
            "board_type": board_type,
            "files": files,
            "components_json": components,
            "wires_json": wires,
            "boards_json": [{"boardKind": board_type}],
        }
        if project_id:
            updated = store.update_project(project_id, payload)
            if updated:
                return updated
        return store.create_project(payload)

    @mcp.tool()
    def list_projects() -> list[dict[str, Any]]:
        """List local projects, newest first."""
        return get_store().list_projects()

    @mcp.tool()
    def get_project(project_id: Annotated[str, "Project id."]) -> dict[str, Any]:
        """Get one local project by id."""
        proj = get_store().get_project(project_id)
        if not proj:
            return {"error": "project not found"}
        return proj

    @mcp.tool()
    def delete_project(project_id: Annotated[str, "Project id."]) -> dict[str, Any]:
        """Delete a local project."""
        return {"success": get_store().delete_project(project_id)}

    # ── canvas / wiring / code ────────────────────────────────────────────
    @mcp.tool()
    def inspect_canvas(
        components: Annotated[list[dict[str, Any]], "Canvas components."],
        wires: Annotated[list[dict[str, Any]], "Canvas wires."] = [],
    ) -> dict[str, Any]:
        """Inspect a canvas: components by type, pin usage, and wire list."""
        by_type: dict[str, list[str]] = {}
        for c in components:
            by_type.setdefault(str(c.get("metadataId") or c.get("type") or "unknown"), []).append(
                str(c.get("id") or "")
            )
        connections = []
        connected: set[str] = set()
        for w in wires:
            s = w.get("start") or {}
            e = w.get("end") or {}
            s_ref = f"{s.get('componentId')}:{s.get('pinName')}"
            e_ref = f"{e.get('componentId')}:{e.get('pinName')}"
            connected.update([str(s.get("componentId") or ""), str(e.get("componentId") or "")])
            connections.append({"from": s_ref, "to": e_ref, "color": w.get("color"), "id": w.get("id")})
        return {
            "component_count": len(components),
            "wire_count": len(wires),
            "components_by_type": by_type,
            "connections": connections,
            "unconnected_components": [
                str(c.get("id")) for c in components if str(c.get("id")) not in connected
            ],
        }

    @mcp.tool()
    def add_wire(
        components: Annotated[list[dict[str, Any]], "Canvas components."],
        wires: Annotated[list[dict[str, Any]], "Existing wires."],
        from_part: Annotated[str, "Source component id."],
        from_pin: Annotated[str, "Source pin name."],
        to_part: Annotated[str, "Target component id."],
        to_pin: Annotated[str, "Target pin name."],
        color: Annotated[str, "Wire color."] = "green",
    ) -> dict[str, Any]:
        """Add a wire between two component pins and return the new wire list."""
        ids = {str(c.get("id")) for c in components}
        if from_part not in ids or to_part not in ids:
            return {"error": "component id not found", "wires": wires}
        wire = {
            "id": f"wire_{from_part}_{from_pin}_{to_part}_{to_pin}".replace(".", "_"),
            "start": {"componentId": from_part, "pinName": from_pin, "x": 0, "y": 0},
            "end": {"componentId": to_part, "pinName": to_pin, "x": 0, "y": 0},
            "color": color,
            "signalType": "digital",
        }
        return {"wires": [*wires, wire], "added": wire}

    @mcp.tool()
    def set_file_code(
        files: Annotated[list[dict[str, str]], "Workspace files."],
        name: Annotated[str, "File name to write."],
        content: Annotated[str, "New file content."],
    ) -> dict[str, Any]:
        """Create or replace a source file in a workspace file list."""
        out = [dict(f) for f in files]
        for f in out:
            if f.get("name") == name:
                f["content"] = content
                return {"files": out, "updated": name}
        out.append({"name": name, "content": content})
        return {"files": out, "created": name}

    # ── builds ────────────────────────────────────────────────────────────
    @mcp.tool()
    async def build_project(
        files: Annotated[list[dict[str, str]], "Sketch files."],
        board: Annotated[str, "Board FQBN."] = "arduino:avr:uno",
    ) -> dict[str, Any]:
        """Compile a project with the local toolchain (arduino-cli / ESP-IDF)."""
        from app.mcp.server import compile_project

        return await compile_project(files=files, board=board)

    # ── datasheets ────────────────────────────────────────────────────────
    @mcp.tool()
    def lookup_datasheet(
        query: Annotated[str, "Component id (e.g. 'pro-bme280') or search text."],
    ) -> list[dict[str, Any]]:
        """Find datasheet entries for a canvas component or search text."""
        ds = DatasheetService()
        by_comp = ds.lookup_for_components([query])
        if by_comp:
            return by_comp
        return ds.list_docs(query)

    @mcp.tool()
    def fetch_datasheet(doc_id: Annotated[str, "Datasheet id."]) -> dict[str, Any]:
        """Download (or reuse from cache) a datasheet and verify its checksum."""
        try:
            return DatasheetService().fetch(doc_id)
        except DatasheetError as exc:
            return {"id": doc_id, "status": "error", "error": str(exc)}

    # ── serial logs ───────────────────────────────────────────────────────
    @mcp.tool()
    def list_serial_logs(limit: Annotated[int, "Max entries."] = 200) -> list[dict[str, Any]]:
        """Read recent serial monitor log lines saved locally."""
        return get_store().list_serial_logs(limit=limit)

    @mcp.tool()
    def append_serial_log(
        text: Annotated[str, "Log line or block."],
        board_id: Annotated[str | None, "Board id."] = None,
    ) -> dict[str, Any]:
        """Append a serial monitor line to the local log store."""
        return get_store().add_serial_log(board_id, text)

    # ── exports ───────────────────────────────────────────────────────────
    @mcp.tool()
    def export_bom(
        components: Annotated[list[dict[str, Any]], "Canvas components."],
        metadata: Annotated[dict[str, Any], "Optional metadata by component id."] = {},
    ) -> dict[str, str]:
        """Return a CSV bill of materials for the given canvas components."""
        return {"csv": components_to_bom_csv(components, metadata)}

    # ── PlatformIO projects ───────────────────────────────────────────────
    @mcp.tool()
    def pio_status() -> dict[str, Any]:
        """Report the PlatformIO runtime: system or bundled, platforms, boards."""
        from app.local import pio

        return pio.status()

    @mcp.tool()
    def import_platformio_project(
        path: Annotated[str | None, "Folder of an existing PlatformIO project on this computer (with platformio.ini)."] = None,
        files: Annotated[list[dict[str, str]] | None, "Project files instead of a folder (must include platformio.ini)."] = None,
        env: Annotated[str | None, "Environment from platformio.ini; default_envs is used when omitted."] = None,
        name: Annotated[str | None, "Project name."] = None,
        save: Annotated[bool, "Save the imported project in the local store."] = True,
    ) -> dict[str, Any]:
        """Import a PlatformIO project (platformio.ini, src/, lib/, include/).

        A folder is compiled in place, so edits made in VS Code are used on the
        next Run. The result lists what Velxio cannot build or simulate.
        """
        from app.local import pio

        if path:
            result = pio.import_project_dir(path, env=env, name=name)
        elif files:
            result = pio.materialize_files(files, env=env, name=name)
        else:
            return {"ok": False, "error": "provide 'path' or 'files'"}
        if not result.get("ok"):
            return result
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
            result["project_id"] = result["project"]["id"]
        result.pop("pio_status", None)
        return result

    @mcp.tool()
    def compile_platformio_project(
        project_id: Annotated[str | None, "Saved local project id (from import_platformio_project)."] = None,
        path: Annotated[str | None, "PlatformIO project folder on this computer."] = None,
        env: Annotated[str | None, "Environment from platformio.ini."] = None,
        force: Annotated[bool, "Rebuild even when .pio/build output is up to date."] = False,
    ) -> dict[str, Any]:
        """Compile a PlatformIO project and return firmware for the simulator.

        Uses the user's installed pio when present (and its .pio/build cache),
        otherwise the bundled PlatformIO Core. The output is compiled into the
        simulator format (hex / bin / merged ESP32 flash image).
        """
        from app.local import pio

        directory = path
        chosen_env = env
        if project_id and not directory:
            proj = get_store().get_project(project_id)
            if not proj:
                return {"success": False, "error": "project not found"}
            meta = proj.get("pio") or {}
            directory = meta.get("dir")
            chosen_env = chosen_env or meta.get("env")
        if not directory:
            return {"success": False, "error": "provide 'project_id' or 'path'"}
        result = pio.compile_project(directory, env=chosen_env, force=force)
        result["simulation_ready"] = bool(result.get("success"))
        return result

    @mcp.tool()
    async def build_circuit(
        name: Annotated[str, "Project name."] = "Agent project",
        board_fqbn: Annotated[str, "Board FQBN (e.g. esp32:esp32:esp32, rp2040:rp2040:rpipico, arduino:avr:uno)."] = "arduino:avr:uno",
        components: Annotated[list[dict[str, Any]] | None, "Canvas parts, same format as create_circuit."] = None,
        connections: Annotated[list[dict[str, Any]] | None, "Wires, same format as create_circuit."] = None,
        files: Annotated[list[dict[str, str]] | None, "Source files (or a whole PlatformIO project with platformio.ini)."] = None,
        pio_project_id: Annotated[str | None, "Imported PlatformIO project to build instead of files."] = None,
        pio_path: Annotated[str | None, "PlatformIO project folder to import and build."] = None,
        env: Annotated[str | None, "PlatformIO environment."] = None,
        force: Annotated[bool, "Rebuild even when the PlatformIO build is up to date."] = False,
    ) -> dict[str, Any]:
        """Let the agent build the whole circuit and its firmware.

        Creates the canvas (components + wires + files on a board), saves it as
        a local project so the browser can open it, compiles the firmware
        (PlatformIO-first) and returns everything needed to simulate: project
        id, boards/file groups, components, wires and the compile result.
        """
        import json as _json

        from app.local import pio
        from app.mcp.vlx import build_vlx

        pio_meta = None
        pio_warnings: list[str] = []
        imported: dict[str, Any] | None = None
        meta_proj: dict[str, Any] | None = None
        if pio_project_id:
            meta_proj = get_store().get_project(pio_project_id)
            if not meta_proj:
                return {"success": False, "error": "PlatformIO project not found"}
            pio_meta = meta_proj.get("pio")
            files = files or meta_proj.get("files") or []
            name = name or meta_proj.get("name") or name
        elif pio_path:
            imported = pio.import_project_dir(pio_path, env=env, name=name)
            if not imported.get("ok"):
                return {"success": False, "error": imported.get("error")}
            pio_meta = imported["pio"]
            files = imported["files"]
            env = env or imported["env"]
            board_fqbn = ((imported.get("envs") or {}).get(env) or {}).get("fqbn") or board_fqbn
            name = imported["name"]
            pio_warnings = imported.get("limitations") or []
            components = components or imported.get("components") or []
            connections = connections or imported.get("wires") or []

        source_files = files or [
            {
                "name": "sketch.ino",
                "content": "void setup() {}\nvoid loop() {}\n",
            }
        ]
        if pio_meta:
            if imported is not None:
                boards = imported.get("boards") or []
                groups = imported.get("file_groups") or {}
                comps = imported.get("components") or []
                wires = imported.get("wires") or []
            elif meta_proj is not None:
                boards = _json.loads(meta_proj.get("boards_json") or "[]")
                groups = _json.loads(meta_proj.get("file_groups_json") or "{}")
                comps = _json.loads(meta_proj.get("components_json") or "[]")
                wires = _json.loads(meta_proj.get("wires_json") or "[]")
            else:
                boards, groups, comps, wires = [], {}, [], []
            if not boards:
                kind = (
                    "esp32" if board_fqbn.startswith("esp32:")
                    else "raspberry-pi-pico" if board_fqbn.startswith("rp2040")
                    else "arduino-uno"
                )
                gid = f"group-{kind}"
                boards = [{"id": kind, "boardKind": kind, "x": 100, "y": 100, "activeFileGroupId": gid}]
                groups = {gid: source_files}
            payload = {
                "boards": boards,
                "fileGroups": groups,
                "components": comps,
                "wires": wires,
                "activeBoardId": boards[0].get("id") if boards else None,
            }
        else:
            circuit = {
                "board_fqbn": board_fqbn,
                "components": [
                    {
                        "id": c.get("id", f"comp{i}"),
                        "type": c.get("type", ""),
                        "left": float(c.get("left", 0)),
                        "top": float(c.get("top", 0)),
                        "rotate": int(c.get("rotate", 0)),
                        "attrs": dict(c.get("attrs", {})),
                    }
                    for i, c in enumerate(components or [])
                ],
                "connections": [
                    {
                        "from_part": w.get("from_part", ""),
                        "from_pin": w.get("from_pin", ""),
                        "to_part": w.get("to_part", ""),
                        "to_pin": w.get("to_pin", ""),
                        "color": w.get("color", "green"),
                    }
                    for w in (connections or [])
                ],
                "version": 1,
            }
            try:
                snapshot = _json.loads(build_vlx(circuit, source_files, name, None))
            except (ValueError, KeyError) as exc:
                return {"success": False, "error": f"could not build circuit: {exc}"}
            payload = snapshot
            boards = payload.get("boards") or []
            if boards:
                board_fqbn = next(
                    (v for v, k in {
                        "arduino:avr:uno": "arduino-uno",
                        "arduino:avr:nano:cpu=atmega328": "arduino-nano",
                        "arduino:avr:mega": "arduino-mega",
                        "rp2040:rp2040:rpipico": "raspberry-pi-pico",
                        "esp32:esp32:esp32": "esp32",
                        "esp32:esp32:esp32s3": "esp32-s3",
                        "esp32:esp32:esp32c3": "esp32-c3",
                    }.items() if k == boards[0].get("boardKind")),
                    board_fqbn,
                )

        project = get_store().create_project(
            {
                "name": name,
                "visibility": "private",
                "board_type": (payload["boards"][0]["boardKind"] if payload.get("boards") else "arduino-uno"),
                "files": source_files,
                "file_groups": payload.get("fileGroups") or {},
                "code": source_files[0].get("content", "") if source_files else "",
                "components_json": payload.get("components") or [],
                "wires_json": payload.get("wires") or [],
                "boards_json": payload.get("boards") or [],
                "pio": pio_meta,
            }
        )
        compile_result: dict[str, Any]
        if pio_meta and pio_meta.get("dir"):
            compile_result = pio.compile_project(pio_meta["dir"], env=env or pio_meta.get("env"), force=force)
        else:
            from app.mcp.server import compile_project as mcp_compile

            compile_result = await mcp_compile(files=source_files, board=board_fqbn)
        return {
            "success": bool(compile_result.get("success")),
            "project_id": project["id"],
            "name": project["name"],
            "board_fqbn": board_fqbn,
            "simulation": {
                "boards": payload.get("boards") or [],
                "fileGroups": payload.get("fileGroups") or {},
                "components": payload.get("components") or [],
                "wires": payload.get("wires") or [],
                "activeBoardId": (payload.get("boards") or [{}])[0].get("id"),
            },
            "compile": compile_result,
            "simulation_ready": bool(compile_result.get("success")),
            "limitations": pio_warnings,
        }

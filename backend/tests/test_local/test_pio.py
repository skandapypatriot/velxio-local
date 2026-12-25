"""Tests for the PlatformIO-first local backend (import, compile, cache, MCP)."""

import io
import os
import stat
import sys
import time
import zipfile
from pathlib import Path

import pytest

from app.local import pio

INI = """[platformio]
default_envs = esp32dev

[env]
framework = arduino

[env:esp32dev]
platform = espressif32
board = esp32dev
lib_deps =
    bblanchon/ArduinoJson@^7.0.0

[env:pico]
platform = raspberrypi
board = pico

[env:idf]
platform = espressif32
board = esp32dev
framework = espidf
"""

AVR_INI = """[env:uno]
platform = atmelavr
board = uno
framework = arduino
"""


def _write_project(root: Path, ini: str = INI) -> Path:
    (root / "src").mkdir(parents=True, exist_ok=True)
    (root / "lib" / "MyLib").mkdir(parents=True, exist_ok=True)
    (root / "include").mkdir(parents=True, exist_ok=True)
    (root / "platformio.ini").write_text(ini, encoding="utf-8")
    (root / "src" / "main.cpp").write_text(
        "#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n", encoding="utf-8"
    )
    (root / "lib" / "MyLib" / "MyLib.h").write_text("#pragma once\n", encoding="utf-8")
    (root / "include" / "config.h").write_text("#define X 1\n", encoding="utf-8")
    return root


def test_parse_platformio_ini_envs_and_support():
    cfg = pio.parse_platformio_ini(INI)
    assert cfg["default_envs"] == ["esp32dev"]
    esp = cfg["envs"]["esp32dev"]
    assert esp["supported"] is True
    assert esp["fqbn"] == "esp32:esp32:esp32"
    assert esp["velxio_board"] == "esp32"
    assert esp["framework"] == "arduino"  # inherited from [env]
    assert esp["lib_deps"] == ["bblanchon/ArduinoJson@^7.0.0"]
    pico_env = cfg["envs"]["pico"]
    assert pico_env["fqbn"] == "rp2040:rp2040:rpipico"
    assert pico_env["velxio_board"] == "raspberry-pi-pico"
    idf = cfg["envs"]["idf"]
    assert idf["supported"] is False
    assert any("espidf" in r for r in idf["unsupported_reasons"])


def test_parse_extends_platform_pin_and_interpolation():
    text = """
[env:base]
platform = atmelavr@5.3.0
board = uno
framework = arduino
build_flags = -DNAME=42

[env:child]
extends = env:base
build_flags = ${env:base.build_flags} -DCHILD=1
"""
    cfg = pio.parse_platformio_ini(text)
    child = cfg["envs"]["child"]
    assert child["platform"] == "atmelavr"
    assert child["platform_raw"] == "atmelavr@5.3.0"
    assert child["board"] == "uno"
    assert child["supported"] is True
    assert "-DCHILD=1" in " ".join(child["build_flags"])


def test_import_project_folder(tmp_path):
    root = _write_project(tmp_path / "my-project")
    res = pio.import_project_dir(root)
    assert res["ok"] is True
    names = {f["name"] for f in res["files"]}
    assert {"platformio.ini", "src/main.cpp", "lib/MyLib/MyLib.h", "include/config.h"} <= names
    assert res["env"] == "esp32dev"
    assert res["supported"] is True
    assert res["boards"][0]["boardKind"] == "esp32"
    assert res["pio"]["dir"] == str(root.resolve())
    assert any("lib_deps" in line for line in res["limitations"])
    # .pio must not be imported as source
    (root / ".pio" / "build" / "x").mkdir(parents=True)
    (root / ".pio" / "build" / "x" / "junk.txt").write_text("junk")
    res2 = pio.import_project_dir(root)
    assert not any(f["name"].startswith(".pio/") for f in res2["files"])


def test_import_project_missing_ini(tmp_path):
    res = pio.import_project_dir(tmp_path)
    assert res["ok"] is False
    assert "platformio.ini" in res["error"]


def test_compile_rejects_unsupported_framework(tmp_path, monkeypatch):
    root = _write_project(tmp_path / "idf", AVR_INI.replace("atmelavr", "espressif32").replace("uno", "esp32dev"))
    (root / "platformio.ini").write_text(
        "[env:idf]\nplatform = espressif32\nboard = esp32dev\nframework = espidf\n", encoding="utf-8"
    )
    res = pio.compile_project(root)
    assert res["success"] is False
    assert "framework" in res["error"].lower() or "espidf" in res["error"].lower()


@pytest.mark.skipif(sys.platform == "win32", reason="fake pio uses a POSIX shell script")
def test_compile_uses_fake_pio_and_reuses_build(tmp_path, monkeypatch):
    root = _write_project(tmp_path / "avr", AVR_INI)
    log = tmp_path / "pio.log"
    script = tmp_path / "pio"
    script.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> "{log}"\n'
        'd=""; e=""; prev=""\n'
        'for a in "$@"; do\n'
        '  if [ "$prev" = "-d" ]; then d="$a"; fi\n'
        '  if [ "$prev" = "-e" ]; then e="$a"; fi\n'
        '  prev="$a"\n'
        "done\n"
        'mkdir -p "$d/.pio/build/$e"\n'
        'case "$e" in\n'
        "  uno) printf ':00000001FF\\n' > \"$d/.pio/build/$e/firmware.hex\" ;;\n"
        "  pico) printf 'BIN' > \"$d/.pio/build/$e/firmware.bin\"; printf 'UF2' > \"$d/.pio/build/$e/firmware.uf2\" ;;\n"
        "esac\n"
        "exit 0\n",
        encoding="utf-8",
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("VELXIO_PIO_BIN", str(script))
    monkeypatch.setenv("FAKE_PIO_LOG", str(log))
    monkeypatch.setenv("VELXIO_DATA_DIR", str(tmp_path / "data"))

    info = pio.find_pio()
    assert info["available"] is True
    assert info["source"] == "system"

    res = pio.compile_project(root)
    assert res["success"] is True, res
    assert res["compiler"] == "platformio"
    assert res["hex_content"].strip() == ":00000001FF"
    assert res["cached"] is False
    assert len(log.read_text().splitlines()) == 1

    # Sources not changed: built output is newer -> reused without running pio.
    again = pio.compile_project(root)
    assert again["success"] is True
    assert again["cached"] is True
    assert len(log.read_text().splitlines()) == 1

    # Source edit (like a VS Code save) -> rebuilds.
    time.sleep(0.02)
    (root / "src" / "main.cpp").write_text("#include <Arduino.h>\nvoid setup(){}\nvoid loop(){}\n// edit\n")
    rebuilt = pio.compile_project(root)
    assert rebuilt["success"] is True and rebuilt["cached"] is False
    assert len(log.read_text().splitlines()) == 2

    # force=True bypasses the cache check.
    forced = pio.compile_project(root, force=True)
    assert forced["cached"] is False
    assert len(log.read_text().splitlines()) == 3


@pytest.mark.skipif(sys.platform == "win32", reason="fake pio uses a POSIX shell script")
def test_compile_rp2040_returns_bin_and_uf2(tmp_path, monkeypatch):
    root = _write_project(tmp_path / "pico", "[env:pico]\nplatform = raspberrypi\nboard = pico\nframework = arduino\n")
    script = tmp_path / "pio"
    script.write_text(
        "#!/bin/sh\n"
        'd=""; e=""; prev=""\n'
        'for a in "$@"; do\n'
        '  if [ "$prev" = "-d" ]; then d="$a"; fi\n'
        '  if [ "$prev" = "-e" ]; then e="$a"; fi\n'
        '  prev="$a"\n'
        "done\n"
        'mkdir -p "$d/.pio/build/$e"\n'
        "printf 'BIN' > \"$d/.pio/build/$e/firmware.bin\"\n"
        "printf 'UF2' > \"$d/.pio/build/$e/firmware.uf2\"\n"
        "exit 0\n",
        encoding="utf-8",
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("VELXIO_PIO_BIN", str(script))
    monkeypatch.setenv("VELXIO_DATA_DIR", str(tmp_path / "data"))
    res = pio.compile_project(root)
    assert res["success"] is True, res
    assert res["binary_type"] == "bin"
    assert res["binary_content"] == "QklO"  # base64("BIN")
    assert res["uf2_content"] == "VUYy"  # base64("UF2")


def test_routes_import_and_compile(client, tmp_path, monkeypatch):
    if sys.platform == "win32":
        pytest.skip("fake pio uses a POSIX shell script")
    root = _write_project(tmp_path / "avr-route", AVR_INI)
    script = tmp_path / "pio-route"
    script.write_text(
        "#!/bin/sh\n"
        'd=""; e=""; prev=""\n'
        'for a in "$@"; do\n'
        '  if [ "$prev" = "-d" ]; then d="$a"; fi\n'
        '  if [ "$prev" = "-e" ]; then e="$a"; fi\n'
        '  prev="$a"\n'
        "done\n"
        'mkdir -p "$d/.pio/build/$e"\n'
        'printf ":00000001FF\\n" > "$d/.pio/build/$e/firmware.hex"\n'
        "exit 0\n",
        encoding="utf-8",
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("VELXIO_PIO_BIN", str(script))

    st = client.get("/api/local/pio/status")
    assert st.status_code == 200
    assert st.json()["available"] is True
    assert st.json()["source"] == "system"

    imported = client.post("/api/local/pio/import", json={"path": str(root)})
    assert imported.status_code == 200, imported.text
    body = imported.json()
    assert body["ok"] is True
    pid = body["project"]["id"]
    stored = client.get(f"/api/local/projects/{pid}").json()
    assert stored["pio"]["dir"] == str(root.resolve())
    assert stored["board_type"] == "arduino-uno"

    compiled = client.post("/api/local/pio/compile", json={"project_id": pid})
    assert compiled.status_code == 200, compiled.text
    result = compiled.json()
    assert result["success"] is True
    assert result["hex_content"].strip() == ":00000001FF"

    # zip import
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("proj/platformio.ini", AVR_INI)
        zf.writestr("proj/src/main.cpp", "#include <Arduino.h>\nvoid setup(){}\nvoid loop(){}\n")
    zres = client.post(
        "/api/local/pio/import?name=zipped",
        content=buf.getvalue(),
        headers={"Content-Type": "application/zip"},
    )
    assert zres.status_code == 200, zres.text
    assert zres.json()["name"] == "zipped"
    assert zres.json()["project"]["pio"]["env"] == "uno"


def test_mcp_build_circuit(client):
    import asyncio

    from app.mcp.server import mcp

    build_circuit = mcp._tool_manager._tools["build_circuit"].fn
    result = asyncio.run(
        build_circuit(
            name="agent blink",
            board_fqbn="arduino:avr:uno",
            components=[
                {"id": "led1", "type": "wokwi-led", "left": 200, "top": 100, "attrs": {"color": "red"}},
            ],
            connections=[
                {"from_part": "uno", "from_pin": "13", "to_part": "led1", "to_pin": "A", "color": "green"},
            ],
            files=[{"name": "sketch.ino", "content": "void setup(){pinMode(13,OUTPUT);}\nvoid loop(){}\n"}],
        )
    )
    # Compilation is not possible in the test environment (no pio/arduino-cli);
    # the circuit + project must still be created and returned.
    assert result["project_id"]
    assert result["simulation"]["boards"][0]["boardKind"] == "arduino-uno"
    assert result["simulation"]["components"][0]["metadataId"] == "led"
    assert result["simulation"]["wires"]
    stored = client.get(f"/api/local/projects/{result['project_id']}").json()
    assert stored["name"] == "agent blink"
    assert "sketch.ino" in stored["code"] or "void setup" in stored["code"]
    assert stored["boards_json"] and stored["components_json"]

"""Tests for the bundled Arduino toolchain archive and default CLI entry."""

import json
import os
import sys
import zipfile
from pathlib import Path

from app.local import cli, paths, toolchains


def _make_bundle(tmp_path: Path, monkeypatch) -> Path:
    bundle = tmp_path / "toolchains" / "toolchains.zip"
    bundle.parent.mkdir(parents=True)
    exe = "arduino-cli.exe" if sys.platform == "win32" else "arduino-cli"
    files = {
        "manifest.json": json.dumps({"version": 1, "cores": ["arduino:avr@1.8.8"], "arduino_cli": "1.6.1"}),
        f"arduino-cli/{exe}": b"fake-cli",
        "arduino-data/arduino-cli.yaml": b"board_manager:\n  additional_urls: []\n",
        "arduino-data/packages/arduino/hardware/avr/1.8.8/boards.txt": b"uno.name=Arduino Uno\n",
        "arduino-data/packages/arduino/tools/avr-gcc/7.3.0/bin/avr-gcc": b"\x7fELF fake",
    }
    with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    monkeypatch.setenv(toolchains.BUNDLE_ENV, str(bundle))
    monkeypatch.setenv("VELXIO_DATA_DIR", str(tmp_path / "data"))
    for var in (
        "ARDUINO_DIRECTORIES_DATA",
        "ARDUINO_DIRECTORIES_DOWNLOADS",
        "ARDUINO_DIRECTORIES_USER",
        "ARDUINO_CLI_BIN",
    ):
        monkeypatch.delenv(var, raising=False)
    return bundle


def test_bundle_extracts_once_and_configures_env(tmp_path, monkeypatch):
    _make_bundle(tmp_path, monkeypatch)

    info = toolchains.status()
    assert info["bundled"] is True
    assert info["extracted"] is False
    # status must not extract 3 GB just to print the runtime state
    assert not toolchains.install_dir().exists()

    result = toolchains.configure_env()
    assert result["extracted_now"] is True
    assert result["extracted"] is True
    assert "arduino:avr@1.8.8" in result["cores"]
    assert result["arduino_cli"] and Path(result["arduino_cli"]).is_file()

    inst = toolchains.install_dir()
    assert Path(os.environ["ARDUINO_DIRECTORIES_DATA"]) == inst / "arduino-data"
    assert os.environ["ARDUINO_CLI_BIN"] == result["arduino_cli"]
    assert str(Path(result["arduino_cli"]).parent) in os.environ["PATH"].split(os.pathsep)
    if os.name != "nt":
        tool = inst / "arduino-data/packages/arduino/tools/avr-gcc/7.3.0/bin/avr-gcc"
        assert os.access(tool, os.X_OK)

    marker = inst / "manifest.json"
    mtime = marker.stat().st_mtime_ns
    again = toolchains.configure_env()
    assert again["extracted_now"] is False
    assert marker.stat().st_mtime_ns == mtime


def test_missing_bundle_is_a_noop(tmp_path, monkeypatch):
    monkeypatch.setenv(toolchains.BUNDLE_ENV, str(tmp_path / "nope.zip"))
    monkeypatch.setenv("VELXIO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(toolchains, "bundle_path", lambda: None)
    assert toolchains.status()["bundled"] is False
    assert toolchains.configure_env()["extracted"] is False


def test_cli_no_args_means_serve(monkeypatch):
    seen = {}

    def fake_serve(args):
        seen["host"] = args.host
        seen["port"] = args.port
        seen["no_browser"] = args.no_browser
        seen["headless"] = args.headless
        return 0

    monkeypatch.setattr(cli, "cmd_serve", fake_serve)
    assert cli.main([]) == 0
    assert seen == {"host": "127.0.0.1", "port": 3080, "no_browser": False, "headless": False}

    assert cli.main(["--port", "9000", "--headless"]) == 0
    assert seen["port"] == 9000 and seen["headless"] is True


def test_browser_url_uses_loopback_for_wildcard_hosts():
    assert cli._browser_url("0.0.0.0", 3080) == "http://127.0.0.1:3080/editor"
    assert cli._browser_url("127.0.0.1", 4000) == "http://127.0.0.1:4000/editor"

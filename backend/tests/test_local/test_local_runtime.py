import json
import zipfile
from pathlib import Path

import pytest

from app.local import adapters
from app.local.ai import AIError, AIService
from app.local.datasheets import DatasheetService
from app.local.exports import components_to_bom_csv
from app.local.store import LocalStore, get_store
from conftest import make_zip, sha256_bytes


# ── status & adapters ────────────────────────────────────────────────────────
def test_status_is_unlocked_and_local(client):
    r = client.get("/api/local/status")
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "local"
    assert body["unlocked"] is True
    assert "adapters" in body
    assert "esp32" in body["adapters"]


def test_adapters_missing_messages_are_not_paywalls(tmp_path, monkeypatch):
    monkeypatch.setenv("VELXIO_ADAPTERS_DIR", str(tmp_path / "adapters"))
    info = adapters.detect()
    assert info["esp32"]["available"] is False
    assert info["stm32"]["available"] is False
    assert info["pi"]["available"] is False
    for key in ("esp32", "stm32", "pi"):
        note = info[key]["note"]
        assert "not installed" in note
        assert "paywall" in note.lower()
        assert "velxio pro" not in note.lower()
        assert "upgrade" not in note.lower()
    assert "not installed" in adapters.missing_message("raspberry-pi-3")
    assert "not installed" in adapters.missing_message("stm32f4")
    assert "not installed" in adapters.missing_message("esp32")


def test_esp32_adapter_detects_both_libraries(tmp_path, monkeypatch):
    monkeypatch.setenv("VELXIO_ADAPTERS_DIR", str(tmp_path / "adapters"))
    qdir = tmp_path / "adapters" / "qemu"
    qdir.mkdir(parents=True)
    (qdir / f"libqemu-xtensa{adapters.LIB_EXT}").write_bytes(b"x")
    assert adapters.detect()["esp32"]["available"] is False
    (qdir / f"libqemu-riscv32{adapters.LIB_EXT}").write_bytes(b"x")
    assert adapters.detect()["esp32"]["available"] is True


# ── projects ─────────────────────────────────────────────────────────────────
def test_project_crud(client):
    created = client.post(
        "/api/local/projects",
        json={"name": "Blink demo", "board_type": "arduino-uno", "components_json": "[1]", "wires_json": "[]"},
    )
    assert created.status_code == 200
    proj = created.json()
    pid = proj["id"]
    assert proj["name"] == "Blink demo"

    listed = client.get("/api/local/projects").json()
    assert any(p["id"] == pid for p in listed)

    updated = client.put(f"/api/local/projects/{pid}", json={"name": "Blink v2", "code": "void setup(){}"})
    assert updated.status_code == 200
    assert updated.json()["name"] == "Blink v2"

    dup = client.post(f"/api/local/projects/{pid}/duplicate", json={"name": "Copy"})
    assert dup.status_code == 200
    assert dup.json()["id"] != pid

    assert client.get(f"/api/local/projects/{pid}").json()["code"] == "void setup(){}"
    assert client.delete(f"/api/local/projects/{pid}").json()["success"] is True
    assert client.get(f"/api/local/projects/{pid}").status_code == 404


# ── settings ─────────────────────────────────────────────────────────────────
def test_settings_mask_api_key(client):
    r = client.put("/api/local/settings", json={"ai_api_key": "sk-secret-123", "ai_model": "gpt-test"})
    assert r.status_code == 200
    body = client.get("/api/local/settings").json()
    assert body["ai_model"] == "gpt-test"
    assert body["ai_api_key"] == ""
    assert body["ai_api_key_set"] is True
    # blank key keeps the stored one; store config still has the real key
    client.put("/api/local/settings", json={"ai_api_key": ""})
    store = get_store()
    assert store.get_ai_config()["api_key"] == "sk-secret-123"
    client.put("/api/local/settings", json={"ai_api_key": "sk-secret-123"})


# ── libraries ────────────────────────────────────────────────────────────────
def test_library_zip_upload_and_zip_slip(client):
    good = make_zip({"MyLib/library.properties": b"name=MyLib\n", "MyLib/MyLib.h": b"#pragma once\n"})
    r = client.post("/api/local/libraries/custom?name=MyLib.zip", content=good, headers={"Content-Type": "application/zip"})
    assert r.status_code == 200, r.text
    libs = client.get("/api/local/libraries/custom").json()
    assert any(l["name"] == "MyLib" for l in libs)

    bad = make_zip({"../evil.txt": b"boom"})
    r2 = client.post("/api/local/libraries/custom?name=Evil.zip", content=bad, headers={"Content-Type": "application/zip"})
    assert r2.status_code == 400
    assert not any(l["name"] == "Evil" for l in client.get("/api/local/libraries/custom").json())


# ── chips ────────────────────────────────────────────────────────────────────
def test_chips_crud(client):
    r = client.post("/api/local/chips", json={"name": "My Chip", "source_c": "int main(){}", "chip_json": '{"pins":["A"]}'})
    assert r.status_code == 200
    cid = r.json()["id"]
    assert any(c["id"] == cid for c in client.get("/api/local/chips").json())
    assert client.delete(f"/api/local/chips/{cid}").json()["success"] is True


# ── datasheets ───────────────────────────────────────────────────────────────
def test_datasheet_fetch_verify_and_checksum_failure(client, data_dir):
    payload = b"%PDF-1.4 test datasheet"
    src = data_dir / "sample.pdf"
    src.write_bytes(payload)
    digest = sha256_bytes(payload)
    cache = data_dir / "datasheets"
    cache.mkdir(parents=True, exist_ok=True)
    manifest = {
        "documents": [
            {
                "id": "test-doc-ok",
                "title": "Test OK Datasheet",
                "vendor": "TestCo",
                "url": src.as_uri(),
                "filename": "test-doc-ok.pdf",
                "sha256": digest,
                "component_ids": ["pro-bme280"],
            },
            {
                "id": "test-doc-badhash",
                "title": "Test Bad Hash",
                "vendor": "TestCo",
                "url": src.as_uri(),
                "filename": "test-doc-bad.pdf",
                "sha256": "0" * 64,
                "component_ids": ["pro-bme688"],
            },
        ]
    }
    (cache / "manifest.local.json").write_text(json.dumps(manifest))

    docs = client.get("/api/local/datasheets").json()
    ids = {d["id"] for d in docs}
    assert {"test-doc-ok", "test-doc-badhash"} <= ids

    r = client.post("/api/local/datasheets/test-doc-ok/fetch")
    assert r.status_code == 200, r.text
    info = r.json()
    assert info["cached"] is True
    assert info["sha256"] == digest
    f = client.get("/api/local/datasheets/test-doc-ok/file")
    assert f.status_code == 200
    assert f.content == payload

    bad = client.post("/api/local/datasheets/test-doc-badhash/fetch")
    assert bad.status_code == 502
    assert "checksum mismatch" in bad.json()["detail"]

    verified = client.post("/api/local/datasheets/verify").json()
    ok = next(v for v in verified if v["id"] == "test-doc-ok")
    assert ok["valid"] is True

    matched = client.get("/api/local/datasheets?component_id=pro-bme280").json()
    assert any(m["id"] == "test-doc-ok" for m in matched)

    # offline reuse: a second fetch without force must not need the source file
    src.unlink()
    again = client.post("/api/local/datasheets/test-doc-ok/fetch").json()
    assert again["cached"] is True


def test_datasheet_mirror_override(data_dir, monkeypatch):
    store = LocalStore()
    mirror_dir = data_dir / "mirror"
    mirror_dir.mkdir(exist_ok=True)
    payload = b"mirrored-pdf"
    (mirror_dir / "mirror.pdf").write_bytes(payload)
    store.update_settings({"datasheet_mirror": mirror_dir.as_uri()})
    cache = data_dir / "datasheets"
    (cache / "manifest.local.json").write_text(
        json.dumps(
            {
                "documents": [
                    {
                        "id": "test-doc-mirror",
                        "title": "Mirror doc",
                        "url": "https://example.invalid/does-not-exist.pdf",
                        "filename": "mirror.pdf",
                        "sha256": sha256_bytes(payload),
                    }
                ]
            }
        )
    )
    ds = DatasheetService(store)
    result = ds.fetch("test-doc-mirror")
    assert result["status"] == "cached"
    assert result["cached"] is True


# ── AI proxy ─────────────────────────────────────────────────────────────────
class _Resp:
    def __init__(self, data):
        self._data = data

    def raise_for_status(self):
        return None

    def json(self):
        return self._data


class _FakeClient:
    def __init__(self, data):
        self.data = data
        self.calls = []

    def post(self, url, json=None, headers=None):
        self.calls.append((url, json, headers))
        return _Resp(self.data)

    def close(self):
        pass


def test_ai_proxy_openai_and_ollama():
    store = LocalStore()
    store.update_settings({"ai_provider": "openai-compatible", "ai_base_url": "http://ai.local/v1", "ai_model": "m1", "ai_api_key": "k1"})
    fake = _FakeClient({"model": "m1", "choices": [{"message": {"content": "hello"}}]})
    svc = AIService(store, client=fake)  # type: ignore[arg-type]
    out = svc.chat([{"role": "user", "content": "hi"}])
    assert out["content"] == "hello"
    url, body, headers = fake.calls[0]
    assert url == "http://ai.local/v1/chat/completions"
    assert headers["Authorization"] == "Bearer k1"
    assert body["messages"][0]["content"] == "hi"

    store.update_settings({"ai_provider": "ollama", "ai_base_url": "http://localhost:11434", "ai_model": "llama3.1"})
    fake2 = _FakeClient({"message": {"content": "local answer"}})
    svc2 = AIService(store, client=fake2)  # type: ignore[arg-type]
    out2 = svc2.chat([{"role": "user", "content": "hi"}])
    assert out2["content"] == "local answer"
    assert fake2.calls[0][0] == "http://localhost:11434/api/chat"
    assert store.get_ai_config()["api_key"] == "k1"  # unchanged by ollama path


def test_ai_proxy_error_is_reported():
    store = LocalStore()
    store.update_settings({"ai_base_url": ""})

    class _Boom:
        def post(self, *a, **k):
            raise RuntimeError("refused")

    svc = AIService(store, client=_Boom())  # type: ignore[arg-type]
    with pytest.raises(AIError):
        svc.chat([{"role": "user", "content": "hi"}])


# ── exports, serial logs, BOM ────────────────────────────────────────────────
def test_bom_csv_export(client):
    csv_text = components_to_bom_csv(
        [
            {"metadataId": "pro-bme280"},
            {"metadataId": "pro-bme280"},
            {"metadataId": "led"},
        ],
        {"pro-bme280": {"name": "BME280", "category": "sensors"}, "led": {"name": "LED", "category": "output"}},
    )
    assert "BME280" in csv_text and ",2" in csv_text
    assert "LED" in csv_text

    r = client.post("/api/local/export/bom", json={"components": [{"metadataId": "led"}], "format": "csv"})
    assert r.status_code == 200
    assert "Component ID" in r.text


def test_serial_logs(client):
    client.post("/api/local/serial-logs", json={"board_id": "b1", "text": "boot ok"})
    logs = client.get("/api/local/serial-logs?board_id=b1").json()
    assert logs and logs[-1]["text"] == "boot ok"


# ── CLI & MCP ────────────────────────────────────────────────────────────────
def test_cli_status_bom_and_datasheet_list(tmp_path, capsys):
    from app.local import cli

    assert cli.main(["status"]) == 0
    out = capsys.readouterr().out
    assert "unlocked" in out.lower() or '"unlocked": true' in out

    comps = tmp_path / "components.json"
    comps.write_text(json.dumps([{"id": "c1", "metadataId": "led"}, {"id": "c2", "metadataId": "led"}]))
    bom_out = tmp_path / "bom.csv"
    assert cli.main(["bom", str(comps), "-o", str(bom_out)]) == 0
    text = bom_out.read_text()
    assert text.startswith("Designators,Quantity,Component ID,Name,Category,Value,Properties")
    assert ",2,led," in text

    assert cli.main(["datasheet", "list", "--query", "bme"]) == 0
    assert "bme" in capsys.readouterr().out.lower()
    assert cli.main(["adapters"]) == 0


def test_mcp_local_tools_registered():
    from app.mcp.server import mcp

    # FastMCP keeps registered tools in a manager; tolerate minor API differences.
    tools = None
    for attr in ("_tool_manager", "tool_manager"):
        tm = getattr(mcp, attr, None)
        if tm is not None and hasattr(tm, "list_tools"):
            tools = tm.list_tools()
            break
    if tools is None and hasattr(mcp, "get_tools"):
        tools = list(mcp.get_tools().values())
    assert tools is not None
    names = {getattr(t, "name", None) for t in tools}
    assert any(n and "local" in n for n in names), names

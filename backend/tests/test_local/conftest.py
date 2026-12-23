import hashlib
import io
import os
import tempfile
import zipfile
from pathlib import Path

import pytest

# Isolate the local runtime before app.main is imported (register_local runs at import).
_TMP = Path(tempfile.mkdtemp(prefix="velxio-local-test-"))
os.environ["VELXIO_DATA_DIR"] = str(_TMP)
os.environ["VELXIO_DATASHEET_CACHE"] = str(_TMP / "datasheets")

from fastapi.testclient import TestClient  # noqa: E402

from app.local import paths  # noqa: E402
from app.local.db import init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    paths.ensure_dirs()
    init_db()
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def data_dir():
    return _TMP


def make_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

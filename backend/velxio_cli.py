"""Packaged entry point for `velxio.exe` / `velxio`."""
from __future__ import annotations

import sys
from pathlib import Path

# When frozen by PyInstaller, app.* and the backend folder are added via the
# spec's pathex / hiddenimports. In a source checkout make backend importable.
if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from app.local.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env bash
# Build frontend + bundled toolchains + single-file Linux executable: dist/velxio
# Usage: ./build-exe.sh [--skip-frontend] [--skip-install] [--skip-toolchains]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

SKIP_FRONTEND=0
SKIP_INSTALL=0
SKIP_TOOLCHAINS=0
for arg in "$@"; do
  case "$arg" in
    --skip-frontend) SKIP_FRONTEND=1 ;;
    --skip-install) SKIP_INSTALL=1 ;;
    --skip-toolchains) SKIP_TOOLCHAINS=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [ "$SKIP_FRONTEND" -eq 0 ]; then
  echo "==> Building frontend (VITE_LOCAL_BUILD=true)"
  (
    cd frontend
    if [ "$SKIP_INSTALL" -eq 0 ] && [ ! -d node_modules ]; then npm install --no-audit --no-fund --include=optional; fi
    VITE_LOCAL_BUILD=true npm run build:docker
  )
fi

BUNDLE="$ROOT/runtime/toolchains/toolchains.zip"
if [ "$SKIP_TOOLCHAINS" -eq 0 ]; then
  echo "==> Building bundled toolchains (PlatformIO Core + atmelavr, espressif32, raspberrypi platforms)"
  python3 "$ROOT/packaging/build_toolchains.py" --out "$BUNDLE"
elif [ ! -f "$BUNDLE" ]; then
  echo "WARNING: runtime/toolchains/toolchains.zip not found: the exe will not include compilers." >&2
fi

VENV="$ROOT/backend/.venv"
if [ ! -d "$VENV" ]; then
  echo "==> Creating Python virtualenv"
  python3 -m venv "$VENV"
fi
PY="$VENV/bin/python"
PI="$VENV/bin/pyinstaller"

if [ "$SKIP_INSTALL" -eq 0 ]; then
  echo "==> Installing backend build requirements"
  "$PY" -m pip install --upgrade pip
  "$PY" -m pip install -r "$ROOT/backend/requirements.txt" -r "$ROOT/backend/requirements-build.txt"
fi

echo "==> Running PyInstaller"
"$PI" --noconfirm --clean "$ROOT/packaging/velxio.spec"

EXE="$ROOT/dist/velxio"
if [ ! -f "$EXE" ]; then
  echo "Build finished but dist/velxio is missing" >&2
  exit 1
fi
SIZE=$(du -h "$EXE" | cut -f1)
echo "==> Built $EXE ($SIZE)"
echo "    Run: \"$EXE\"   (starts server + opens browser on http://127.0.0.1:3080/editor)"

# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the single-file Velxio local runtime (velxio.exe / velxio)."""
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve().parent  # noqa: F821 (SPECPATH is injected by PyInstaller)
BACKEND = ROOT / "backend"
FRONTEND_DIST = ROOT / "frontend" / "dist"

datas = [(str(BACKEND / "app" / "local" / "datasheets_manifest.json"), "app/local")]
datas += collect_data_files("app")
if FRONTEND_DIST.is_dir() and (FRONTEND_DIST / "index.html").is_file():
    datas.append((str(FRONTEND_DIST), "frontend_dist"))
# Pre-built PlatformIO toolchains (PlatformIO core dir with the atmelavr,
# espressif32 and raspberrypi platforms). Built by packaging/build_toolchains.py.
# No size cap: the payload rides inside the onefile executable (PyInstaller's
# archive limit is 4 GiB).
TOOLCHAIN_BUNDLE = ROOT / "runtime" / "toolchains" / "toolchains.zip"
if TOOLCHAIN_BUNDLE.is_file():
    datas.append((str(TOOLCHAIN_BUNDLE), "toolchains"))

# PlatformIO Core (pio) runs inside the executable. Its builder scripts are
# loaded from disk by SCons, so they are added as data files too; the compiled
# platform packages are in the toolchains zip.
datas += collect_data_files("platformio", include_py_files=True)

hiddenimports = []
# SCons is loaded from the bundled tool-scons package at run time, so
# PyInstaller's static analysis does not see its standard-library imports.
hiddenimports += [
    "optparse", "cmd", "cProfile", "dbm", "filecmp", "getopt", "gettext",
    "pdb", "pprint", "socketserver", "sysconfig", "timeit", "unittest",
    "zipimport", "difflib", "doctest", "textwrap", "pickle", "random",
    "weakref", "types",
]
if sys.platform == "win32":
    hiddenimports.append("winreg")
for pkg in (
    "app",
    "uvicorn",
    "fastapi",
    "starlette",
    "pydantic",
    "anyio",
    "httpx",
    "httpcore",
    "websockets",
    "mcp",
    "platformio",
):
    try:
        hiddenimports += collect_submodules(pkg)
    except Exception:
        pass

block_cipher = None

a = Analysis(  # noqa: F821
    [str(BACKEND / "velxio_cli.py")],
    pathex=[str(BACKEND)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "pytest", "IPython", "notebook"],
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)  # noqa: F821

exe = EXE(  # noqa: F821
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name="velxio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)

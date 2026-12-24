#!/usr/bin/env python3
"""Build runtime/toolchains/toolchains.zip for the single-file executable.

The archive contains arduino-cli plus pre-installed Arduino cores:

    arduino:avr        Arduino Uno / Nano / Mega / ATTiny boards
    rp2040:rp2040      Raspberry Pi Pico / Pico W / RP2040 / RP2350
    esp32:esp32        ESP32 / ESP32-S3 / ESP32-C3 Arduino sketches

and every compiler / upload tool those cores use (avr-gcc, avrdude,
arm-none-eabi-gcc, picotool, xtensa and RISC-V ESP GCC, esptool, ...).

Usage:
    python packaging/build_toolchains.py [--out runtime/toolchains/toolchains.zip]
                                         [--cores arduino:avr,rp2040:rp2040,esp32:esp32]
                                         [--arduino-cli-version 1.6.1] [--keep-work]

The script runs on Windows, Linux and macOS. It needs network access and a
few GB of free disk space. The output archive is bundled by packaging/velxio.spec
and extracted on first run by backend/app/local/toolchains.py.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "runtime" / "toolchains" / "toolchains.zip"
DEFAULT_CORES = ["arduino:avr", "rp2040:rp2040", "esp32:esp32"]
ARDUINO_CLI_VERSION = "1.6.1"
BOARD_MANAGER_URLS = [
    "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
]
# Debuggers/upload helpers not used by compile. Removing them trims the
# payload without touching any compiler or core library.
TRIM_PATTERNS = (
    # debuggers / JTAG helpers: compile never invokes them
    "xtensa-esp-elf-gdb", "riscv32-esp-elf-gdb", "openocd-esp32", "pqt-openocd",
    # ESP32 chip libraries for chips Velxio has no boards for. Velxio targets
    # ESP32 (classic), ESP32-S3 and ESP32-C3; their libs stay.
    "esp32s2-libs", "esp32s31-libs", "esp32c5-libs", "esp32c6-libs",
    "esp32h2-libs", "esp32p4-libs", "esp32p4_es-libs",
)


def _exe(name: str) -> str:
    return name + (".exe" if os.name == "nt" else "")


def _cli_asset_url(version: str) -> tuple[str, str]:
    """(asset filename, URL) of arduino-cli for this platform."""
    system = platform.system().lower()
    if system == "windows":
        asset = f"arduino-cli_{version}_Windows_64bit.zip"
        ext = "zip"
    elif system == "darwin":
        asset = f"arduino-cli_{version}_macOS_64bit.tar.gz"
        ext = "tar.gz"
    else:
        asset = f"arduino-cli_{version}_Linux_64bit.tar.gz"
        ext = "tar.gz"
    url = f"https://github.com/arduino/arduino-cli/releases/download/v{version}/{asset}"
    return ext, url


def _download(url: str, dest: Path, retries: int = 3) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(1, retries + 1):
        try:
            print(f"[toolchains] downloading {url}")
            req = urllib.request.Request(url, headers={"User-Agent": "velxio-toolchain-builder"})
            with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as fh:
                shutil.copyfileobj(resp, fh, length=1024 * 1024)
            if dest.stat().st_size == 0:
                raise RuntimeError("empty download")
            return
        except Exception as exc:
            if attempt == retries:
                raise
            print(f"[toolchains] download failed ({exc}); retry {attempt}/{retries}")
            time.sleep(3 * attempt)


def _install_arduino_cli(version: str, out_dir: Path) -> Path:
    ext, url = _cli_asset_url(version)
    cache = out_dir.parent / "cache"
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / url.rsplit("/", 1)[1]
    if not archive.is_file():
        _download(url, archive)
    cli_dir = out_dir / "arduino-cli"
    cli_dir.mkdir(parents=True, exist_ok=True)
    if ext == "zip":
        with zipfile.ZipFile(archive) as zf:
            for info in zf.infolist():
                if Path(info.filename).name.lower() == "arduino-cli.exe":
                    with zf.open(info) as src, open(cli_dir / "arduino-cli.exe", "wb") as dst:
                        shutil.copyfileobj(src, dst)
    else:
        with tarfile.open(archive, "r:gz") as tf:
            for member in tf.getmembers():
                if Path(member.name).name == "arduino-cli" and member.isfile():
                    src = tf.extractfile(member)
                    assert src is not None
                    with open(cli_dir / "arduino-cli", "wb") as dst:
                        shutil.copyfileobj(src, dst)
    cli = cli_dir / _exe("arduino-cli")
    if not cli.is_file():
        raise RuntimeError(f"arduino-cli binary not found in {archive.name}")
    if os.name != "nt":
        cli.chmod(0o755)
    return cli


def _run(cmd: list[str], env: dict[str, str], *, label: str, retries: int = 2) -> None:
    for attempt in range(1, retries + 1):
        print(f"[toolchains] {label}: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if proc.returncode == 0:
            for line in (proc.stdout or "").splitlines()[-5:]:
                print(f"    {line}")
            return
        print((proc.stdout or "")[-4000:], flush=True)
        if attempt == retries:
            raise SystemExit(f"[toolchains] {label} failed with exit code {proc.returncode}")
        print(f"[toolchains] {label} failed; retry {attempt}/{retries}")
        time.sleep(5 * attempt)


def _trim(data_dir: Path) -> None:
    packages = data_dir / "packages"
    if not packages.is_dir():
        return
    for vendor in packages.iterdir():
        tools = vendor / "tools"
        if not tools.is_dir():
            continue
        for tool in list(tools.iterdir()):
            if any(pattern in tool.name.lower() for pattern in TRIM_PATTERNS):
                print(f"[toolchains] trimming unused tool {vendor.name}:{tool.name}")
                shutil.rmtree(tool, ignore_errors=True)


def _cores_from_tree(data_dir: Path) -> list[str]:
    cores: list[str] = []
    packages = data_dir / "packages"
    if not packages.is_dir():
        return cores
    for vendor in sorted(packages.iterdir()):
        hardware = vendor / "hardware"
        if not hardware.is_dir():
            continue
        for arch in sorted(hardware.iterdir()):
            if not arch.is_dir():
                continue
            for version in sorted(arch.iterdir()):
                if version.is_dir():
                    cores.append(f"{vendor.name}:{arch.name}@{version.name}")
    return cores


def _find_7zip() -> str | None:
    for candidate in (
        shutil.which("7z"),
        shutil.which("7zz"),
        r"C:\Program Files\7-Zip\7z.exe",
        r"C:\Program Files (x86)\7-Zip\7z.exe",
    ):
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def _zip_with_7zip(sevenzip: str, out_zip: Path, src_dir: Path) -> None:
    print(f"[toolchains] zipping payload with 7-Zip: {out_zip}")
    proc = subprocess.run(
        [sevenzip, "a", "-tzip", "-mx=5", "-mmt=on", "-bso0", "-bsp0", str(out_zip), "*"],
        cwd=src_dir,
    )
    if proc.returncode != 0:
        raise SystemExit(f"[toolchains] 7-Zip failed with exit code {proc.returncode}")


def _zip_with_python(out_zip: Path, src_dir: Path) -> None:
    print(f"[toolchains] zipping payload with Python zipfile: {out_zip}")
    total = sum(p.stat().st_size for p in src_dir.rglob("*") if p.is_file())
    done = 0
    last_report = 0
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in sorted(src_dir.rglob("*")):
            if not path.is_file():
                continue
            zf.write(path, path.relative_to(src_dir).as_posix())
            done += path.stat().st_size
            pct = int(done * 100 / total) if total else 0
            if pct >= last_report + 10:
                last_report = pct - pct % 10
                print(f"[toolchains]   {last_report}% ({done // (1024 * 1024)} MB / {total // (1024 * 1024)} MB)", flush=True)


def build(out_zip: Path, cores: list[str], cli_version: str, *, keep_work: bool = False) -> Path:
    out_zip = out_zip.resolve()
    work_root = out_zip.parent.parent.parent / "build" / "toolchains"
    if work_root.exists():
        shutil.rmtree(work_root, ignore_errors=True)
    stage = work_root / "stage"
    stage.mkdir(parents=True)
    data_dir = stage / "arduino-data"
    downloads_dir = stage / "arduino-downloads"
    user_dir = stage / "arduino-user"
    for d in (data_dir, downloads_dir, user_dir):
        d.mkdir(parents=True, exist_ok=True)

    cli = _install_arduino_cli(cli_version, stage)
    (data_dir / "arduino-cli.yaml").write_text(
        "board_manager:\n  additional_urls:\n" + "".join(f"    - {u}\n" for u in BOARD_MANAGER_URLS),
        encoding="utf-8",
    )

    env = dict(os.environ)
    env["ARDUINO_DIRECTORIES_DATA"] = str(data_dir)
    env["ARDUINO_DIRECTORIES_DOWNLOADS"] = str(downloads_dir)
    env["ARDUINO_DIRECTORIES_USER"] = str(user_dir)
    env["PATH"] = str(cli.parent) + os.pathsep + env.get("PATH", "")
    env.setdefault("ARDUINO_UPDATER_ENABLE_NOTIFICATION", "false")

    _run([str(cli), "version"], env, label="arduino-cli version")
    _run([str(cli), "core", "update-index"], env, label="update index")
    for core in cores:
        _run([str(cli), "core", "install", core], env, label=f"install {core}")

    _trim(data_dir)
    # Drop archives and scratch dirs: only the installed tree is needed.
    shutil.rmtree(downloads_dir, ignore_errors=True)
    for scratch in ("tmp", "staging"):
        shutil.rmtree(data_dir / scratch, ignore_errors=True)
    for leftover in list(stage.glob("*.tar.*")) + list(stage.glob("*.zip")):
        leftover.unlink()

    installed = _cores_from_tree(data_dir)
    manifest = {
        "version": 1,
        "arduino_cli": cli_version,
        "cores": installed,
        "platform": f"{platform.system().lower()}-{platform.machine().lower()}",
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    (stage / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    out_zip.parent.mkdir(parents=True, exist_ok=True)
    if out_zip.exists():
        out_zip.unlink()
    sevenzip = _find_7zip()
    if sevenzip:
        _zip_with_7zip(sevenzip, out_zip, stage)
    else:
        _zip_with_python(out_zip, stage)

    size_mb = out_zip.stat().st_size / (1024 * 1024)
    print(f"[toolchains] wrote {out_zip} ({size_mb:.1f} MB), cores: {', '.join(installed)}")
    if not keep_work:
        shutil.rmtree(work_root, ignore_errors=True)
    return out_zip


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="output zip path")
    parser.add_argument("--cores", default=",".join(DEFAULT_CORES), help="comma-separated core ids")
    parser.add_argument("--arduino-cli-version", default=ARDUINO_CLI_VERSION)
    parser.add_argument("--keep-work", action="store_true", help="keep the staging directory")
    args = parser.parse_args(argv)
    cores = [c.strip() for c in args.cores.split(",") if c.strip()]
    build(Path(args.out), cores, args.arduino_cli_version, keep_work=args.keep_work)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# Velxio Local

**A self-hosted fork of [Velxio](https://github.com/davidmonterocrespo24/velxio)** — an open-source Arduino, ESP32 and Raspberry Pi Pico emulator and circuit simulator that runs in the browser.

Velxio Local packs the whole app into **one executable file**. Double-click it: the backend and the frontend start on your own computer, and your default browser opens the editor. The file also carries the compilers, so you can compile for **Arduino (AVR), Raspberry Pi Pico (RP2040) and ESP32** with no internet connection and no Arduino IDE installed.

> This project is a fork. It is not the official Velxio release. The original project lives at [davidmonterocrespo24/velxio](https://github.com/davidmonterocrespo24/velxio), and all credit for the core emulator and simulator goes to its authors. This fork is licensed under the same **AGPLv3** license (see [LICENSE](LICENSE)).

![Velxio Local editor](docs/screenshots/editor.png)

## What this fork adds

- **One file, two servers, one port.** `velxio.exe` (Windows) or `velxio` (Linux) serves the REST API and the web UI on `http://127.0.0.1:3080` and opens the browser at `/editor`.
- **Bundled toolchains inside the executable.** `arduino-cli` plus the Arduino AVR, RP2040 (Pico) and ESP32 cores, with their compilers, are stored in the file. On first start they are extracted once to your data folder; after that, compiling needs no download.
- **No size limit.** The compilers ride inside the single file (PyInstaller archive limit is 4 GiB; the full bundle is about 3 GB). Nothing is stripped to hit an app-store size limit.
- **No accounts, no paywalls.** The "local unlock" overlay removes login gates and marks "online only" features as available. The local panel shows status, projects, datasheets, libraries, chips, AI (bring your own key) and exports.
- **Local data only.** Projects and datasheets live in a local SQLite database under your data folder (default: `%LOCALAPPDATA%\Velxio` on Windows, `~/.local/share/velxio` on Linux).
- **Zero-question startup.** Running the file with no argument starts the server and opens the browser. Flags such as `--port 3081` or `--headless` work without writing `serve` first.

## Screenshots

| Local panel (unlocked build) | Component picker |
| --- | --- |
| ![Local panel](docs/screenshots/local-panel.png) | ![Component picker](docs/screenshots/component-picker.png) |

| Examples gallery | Editor with Blink example |
| --- | --- |
| ![Examples](docs/screenshots/examples.png) | ![Editor](docs/screenshots/editor.png) |

These images are captured from the running app. The `Screenshots` workflow (`.github/workflows/screenshots.yml`) rebuilds them with Playwright and commits them to `docs/screenshots/`.

## Quick start

### Windows

1. Get `velxio.exe` from the [latest release](https://github.com/skandapypatriot/velxio-local/releases) or from a `build-windows` artifact.
2. Double-click `velxio.exe`.
3. Wait for the first-run message. The file extracts its toolchains (about 3 GB, one time) and then opens `http://127.0.0.1:3080/editor` in your default browser.

### Command line

```text
velxio                      start server + open browser (same as: velxio serve)
velxio --port 3081          change the port
velxio serve --headless     start server, do not open a browser
velxio serve --host 0.0.0.0 listen on all interfaces
velxio status               JSON status: data dir, adapters, bundled toolchains
velxio compile blink.ino --board esp32:esp32:esp32 -o blink.hex
velxio datasheet list       list known datasheets
velxio bom parts.json -o bom.csv
velxio mcp                  stdio MCP server for AI assistants
```

Set `VELXIO_NO_BROWSER=1` to turn off the browser window. Set `VELXIO_DATA_DIR` to move the data folder. Set `VELXIO_TOOLCHAIN_BUNDLE` to point at another `toolchains.zip`.

### Supported compile targets

| Family | Board IDs (FQBN) |
| --- | --- |
| Arduino AVR | `arduino:avr:uno`, `arduino:avr:nano`, `arduino:avr:mega`, ATtiny boards |
| Raspberry Pi Pico / RP2040 | `rp2040:rp2040:rpipico`, `rp2040:rp2040:rpipicow`, other RP2040 boards from the cores |
| ESP32 (Arduino sketches) | `esp32:esp32:esp32`, `esp32:esp32:esp32c3`, `esp32:esp32:esp32s3` |

The ESP32 core supports **Arduino C++ sketches** through `arduino-cli`. The pure C **ESP-IDF** compiler stack (`IDF_PATH`) is not inside the executable; `espidf_compiler.available` stays `false` unless you install ESP-IDF yourself.

## How the bundled toolchains work

`packaging/build_toolchains.py` downloads `arduino-cli` and installs the three cores into a staging folder, trims debuggers and unused ESP32 chip libraries, writes `manifest.json` and zips everything to `runtime/toolchains/toolchains.zip`.

`packaging/velxio.spec` adds that zip to the executable. At runtime `backend/app/local/toolchains.py`:

1. finds the archive inside the bundle,
2. extracts it once to `<data_dir>/tools/toolchains` (with a progress message),
3. sets `ARDUINO_DIRECTORIES_DATA`, `ARDUINO_DIRECTORIES_DOWNLOADS`, `ARDUINO_DIRECTORIES_USER` and `ARDUINO_CLI_BIN`,
4. prepends the `arduino-cli` folder to `PATH`.

If you already set those variables, your values win. `velxio status` shows what is bundled and what is extracted, without extracting anything.

## Build from source

Requirements: Node.js 20 or 22 (npm 11 recommended), Python 3.11, and about 12 GB free disk for the toolchain build.

**Windows (PowerShell), output `dist\velxio.exe`:**

```powershell
powershell -ExecutionPolicy Bypass -File .\build-exe.ps1
# optional switches: -SkipFrontend -SkipInstall -SkipToolchains
```

**Linux, output `dist/velxio`:**

```bash
./build-exe.sh
# optional switches: --skip-frontend --skip-install --skip-toolchains
```

Both scripts build the frontend with `VITE_LOCAL_BUILD=true`, build or reuse `runtime/toolchains/toolchains.zip`, install the Python requirements and run PyInstaller.

To build only the toolchain archive:

```bash
python packaging/build_toolchains.py --out runtime/toolchains/toolchains.zip
# --cores arduino:avr,rp2040:rp2040,esp32:esp32  (default: all three)
```

The archive holds binaries for the operating system that built it. Build the Windows archive on Windows.

## GitHub Actions

| Workflow | What it does |
| --- | --- |
| `build-windows.yml` | Builds the frontend, the toolchain archive and `velxio.exe`. Smoke-tests `status`, compiles a sketch for Uno, Pico and ESP32 with the bundled compilers, starts the exe headless, checks `/api/local/status` and `/editor`, and uploads the `velxio.exe` artifact. |
| `Backend Unit Tests` (`backend-unit-tests.yml`) | Runs upstream unit tests (`test/backend/unit/`) and the fork's local runtime tests (`backend/tests/test_local/`). |
| `Screenshots` (`screenshots.yml`) | Starts the app, captures `docs/screenshots/*.png` with Playwright, uploads the artifact and commits the images with `[skip ci]`. |
| `Release` (`release.yml`) | Runs when a check workflow completes on `main`, or by hand (`workflow_dispatch`). When every check for the commit passed, it downloads `velxio.exe` from that commit's `build-windows` run, bumps the patch version (`v3.0.6` → `v3.0.7`), tags the commit and publishes a GitHub release with the exe attached. |

The first release (`v3.0.7`) was created by hand with `workflow_dispatch`. After that, every green `main` commit creates the next release automatically.

## Limitations

- The toolchain archive is about 2.5–3 GB; the executable is about the same size. First start needs time and disk space to extract it.
- Only compilers for the host system are bundled (Windows binaries in `velxio.exe`).
- ESP-IDF C projects and the QEMU-based Raspberry Pi Linux emulation still need their own external files; they are not part of the bundle.
- The exe is unsigned. Windows SmartScreen may ask for confirmation the first time.
- The bundled cores are pinned at the versions in `manifest.json` (`arduino:avr 1.8.8`, `rp2040:rp2040 6.5.0`, `esp32:esp32 4.0.0`, `arduino-cli 1.6.1`).

## Modified and added files (AGPLv3 notice)

This fork changes the upstream project. The main additions and changes are:

- `backend/app/local/*` — local runtime (SQLite store, datasheet cache, AI proxy, adapters, web sockets hook, MCP tools, CLI, `toolchains.py`).
- `backend/app/main.py`, `backend/app/api/routes/simulation.py`, `backend/app/mcp/server.py` — local hooks.
- `frontend/src/localOverlay/*`, `frontend/src/lib/localCatalog.ts`, `frontend/src/services/localService.ts`, `frontend/src/utils/localExports.ts`, `frontend/src/components/velxio-components/LocalPartElement.ts`, `frontend/src/main.tsx`, `frontend/src/App.tsx`, `frontend/src/components/ComponentPickerModal.tsx` — unlock overlay and local panel.
- `packaging/velxio.spec`, `packaging/build_toolchains.py`, `build-exe.ps1`, `build-exe.sh` — single-file build and toolchain bundling.
- `scripts/capture-screenshots.cjs`, `docs/screenshots/*`, `.github/workflows/build-windows.yml`, `.github/workflows/backend-unit-tests.yml`, `.github/workflows/screenshots.yml`, `.github/workflows/release.yml`.
- `backend/tests/test_local/*` — tests for the local runtime and toolchains.

All modified files remain under the GNU Affero General Public License v3.0. See [LICENSE](LICENSE) and [THIRD_PARTY.md](docs/THIRD_PARTY.md) for details.

## Credits

- Original Velxio project: [davidmonterocrespo24/velxio](https://github.com/davidmonterocrespo24/velxio) — AGPLv3; this fork follows the same license.
- Arduino cores and toolchains belong to their vendors: Arduino (AVR), Earle Philhower (arduino-pico), Espressif (arduino-esp32).

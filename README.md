# Velxio Local

**A self-hosted fork of [Velxio](https://github.com/davidmonterocrespo24/velxio)** — an open-source Arduino, ESP32 and Raspberry Pi Pico emulator and circuit simulator that runs in the browser.

Velxio Local packs the whole app into **one executable file**. Double-click it: the backend and the frontend start on your own computer, and your default browser opens the editor. The file also carries **PlatformIO Core** and its compilers, so you can import an existing **PlatformIO project**, edit it in VS Code, click Run in the browser, and compile for **Arduino (AVR), Raspberry Pi Pico (RP2040) and ESP32** with no internet connection.

> This project is a fork. It is not the official Velxio release. The original project lives at [davidmonterocrespo24/velxio](https://github.com/davidmonterocrespo24/velxio), and all credit for the core emulator and simulator goes to its authors. This fork is licensed under the same **AGPLv3** license (see [LICENSE](LICENSE)).

![Velxio Local editor](docs/screenshots/editor.png)

## What this fork adds

- **One file, two servers, one port.** `velxio.exe` (Windows) or `velxio` (Linux) serves the REST API and the web UI on `http://127.0.0.1:3080` and opens the browser at `/editor`.
- **PlatformIO-first compilers inside the executable.** PlatformIO Core plus the `atmelavr`, `espressif32` and `raspberrypi` platforms (compilers, frameworks, SCons) are stored in the file. On first start they are extracted once to your data folder; after that, compiling needs no download. If you already have PlatformIO installed, Velxio uses your install and its `.pio` cache instead.
- **Import existing PlatformIO projects.** Point Velxio at a folder with `platformio.ini`, `src/`, `lib/` (or upload a zip). Velxio reads the environments, loads the files and board, and compiles the folder in place. Edit in VS Code, save, click Run: the browser gets the new firmware. An up-to-date `.pio/build` is reused without rebuilding. See [docs/PIO.md](docs/PIO.md).
- **No size limit.** The compilers ride inside the single file (PyInstaller archive limit is 4 GiB). Nothing is stripped to hit an app-store size limit.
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

## Unlocked sensors in action (GIFs)

These GIFs are recorded from the running app: each one loads an original example
(circuit JSON and sketch template in the editor), presses **Run**, compiles the
sketch for ESP32, and shows the Serial Monitor and the I2C LCD1602 output. Each
sensor demo uses a part that upstream marks "online only", so the GIF shows the
removed paywall working on a real simulation.

| Demo (GIF) | Unlocked part | What the GIF shows |
| --- | --- | --- |
| ![ESP32 blink](docs/gifs/esp32-blink.gif) | Built-in LED (GPIO2) + red LED (GPIO4) | `LED ON` / `LED OFF` in the Serial Monitor while both LEDs blink. Baseline demo. |
| ![ESP32 BME280](docs/gifs/esp32-bme280-temp-hum.gif) | `pro-bme280` (temperature, humidity, pressure) | LCD shows `Temp 24.5 C`, `Hum 58% 1011hPa`; Serial prints the same values. |
| ![ESP32 soil moisture](docs/gifs/esp32-soil-moisture.gif) | `dfr-soil-moisture` (capacitive soil probe) | ADC on GPIO34 reads `1.54 V`; LCD shows `Moist 37% 1.54V`. |
| ![ESP32 MQ7 CO](docs/gifs/esp32-mq7-co.gif) | `dfr-mq7-co` (carbon monoxide gas sensor) | ADC on GPIO34 reads `0.85 V`; LCD shows `CO 18 ppm OK`. |
| ![ESP32 pH](docs/gifs/esp32-ph-meter.gif) | `pro-ph-4502c` (analog pH probe) | ADC on GPIO34 reads `1.67 V`; LCD shows `pH 6.80 Neutral`. |
| ![ESP32 line tracker](docs/gifs/esp32-line-tracker.gif) | `dfr-line-tracker` (digital IR line sensor) | GPIO16 reads HIGH; LCD shows `Line: WHITE` and Serial prints the D1 state. |
| ![ESP32 water flow](docs/gifs/esp32-water-flow.gif) | `pro-yf-s201` (hall-effect flow meter) | Pulses on GPIO27 are counted; LCD and Serial show litres per minute (about `6 L/min`). |

- The examples live in [frontend/src/data/examples-local-unlocked.ts](frontend/src/data/examples-local-unlocked.ts) and appear in the Examples gallery under "unlocked".
- The sketches are self-written and library-free (raw PCF8574/HD44780 LCD driver, raw BME280 registers), so they compile offline with PlatformIO.
- [scripts/capture-gifs.cjs](scripts/capture-gifs.cjs) records the GIFs with Playwright and ffmpeg (`node scripts/capture-gifs.cjs [baseUrl] [outDir]`). The script retries a demo when the ESP32 emulator hits a boot crash on a busy host; setting `VELXIO_ESP32_ICOUNT=4` when you start the server makes the emulated clock instruction-driven and stops those crashes.
- ESP32 simulation needs the optional QEMU adapter files (`libqemu-xtensa.so`, `libqemu-riscv32.so` and the ESP32 ROM `.bin` files). They are not bundled in this fork; set `VELXIO_QEMU_PATH` (or use the app's adapters folder) to run these examples locally.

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
velxio compile my-pio-project          compile a PlatformIO project folder (--env NAME)
velxio pio status           show PlatformIO: system or bundled, platforms
velxio pio import my-pio-project      inspect a PlatformIO project (envs, limits)
velxio pio compile my-pio-project     compile a PlatformIO project folder
velxio datasheet list       list known datasheets
velxio bom parts.json -o bom.csv
velxio mcp                  stdio MCP server for AI assistants
```

Set `VELXIO_NO_BROWSER=1` to turn off the browser window. Set `VELXIO_DATA_DIR` to move the data folder. Set `VELXIO_TOOLCHAIN_BUNDLE` to point at another `toolchains.zip`.

### Supported compile targets

| PlatformIO platform | Boards (FQBN) |
| --- | --- |
| `atmelavr` | Arduino Uno (`arduino:avr:uno`), Nano, Mega |
| `raspberrypi` | Raspberry Pi Pico / Pico W (`rp2040:rp2040:rpipico`, `rpipicow`) |
| `espressif32` | ESP32, ESP32-S3, ESP32-C3 (`esp32:esp32:esp32`, `esp32s3`, `esp32c3`) |

Only the **Arduino framework** is compiled. The pure C **ESP-IDF** compiler stack (`IDF_PATH`) is not inside the executable; `espidf_compiler.available` stays `false` unless you install ESP-IDF yourself.

## PlatformIO projects (VS Code workflow)

Velxio Local is PlatformIO-first. Import a project from the Local panel (folder path or zip), or with the API/CLI/MCP. The project folder is compiled in place with `pio run -d <folder> -e <env>`:

- edit in **VS Code** and save, then click **Run** in the browser; the next build uses the saved files on disk;
- if `.pio/build/<env>/firmware.hex|bin|uf2` is newer than every source file, Velxio returns that build without running `pio`;
- if you have `pio` installed, your platforms, packages and `.pio` cache are used. Otherwise the bundled PlatformIO Core is used.

Read [docs/PIO.md](docs/PIO.md) for the board mapping, the API/MCP tools and the full list of limits.

**What will not work:** non-Arduino frameworks (`framework = espidf`, `zephyr`, ...), platforms other than `atmelavr` / `espressif32` / `raspberrypi` without a system PlatformIO install, boards not in the mapping table, multi-env builds at once, registry `lib_deps` while offline, `data/` flash folders, `extra_scripts`, custom `boards/` JSON and WiFi SSID rewriting. STM32 and Raspberry Pi Linux emulation still need their optional QEMU adapter files. RP2040 hardware PIO state machines are only partly emulated.

## How the bundled toolchains work

`packaging/build_toolchains.py` installs the `atmelavr`, `espressif32` and `raspberrypi` platforms into a private PlatformIO core folder, runs one warm-up build per board family (so frameworks and toolchains are downloaded), trims debuggers and download caches, writes `manifest.json` and zips everything to `runtime/toolchains/toolchains.zip`. PlatformIO Core itself (the Python package) is bundled by PyInstaller from `backend/requirements.txt`.

`packaging/velxio.spec` adds that zip and the PlatformIO package to the executable. At runtime `backend/app/local/toolchains.py`:

1. finds the archive inside the bundle,
2. extracts it once to `<data_dir>/tools/toolchains` (with a progress message),
3. sets `PLATFORMIO_CORE_DIR` to the extracted `<install>/platformio` unless you set your own,
4. `backend/app/local/pio.py` finds `pio` (your install first, then the bundle) and runs `velxio _pio ...` for the bundled core, with its SCons step run by `velxio <scons.py>`.

`velxio status` shows what is bundled and what is extracted, without extracting anything.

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

To build only the toolchain archive (needs `platformio` installed, network and about 10 GB free disk):

```bash
python packaging/build_toolchains.py --out runtime/toolchains/toolchains.zip
# --platforms atmelavr,espressif32,raspberrypi  (default: all three)
# --keep-work  (keep the staging folder)
# --platforms atmelavr  (small test archive)
```

The archive holds binaries for the operating system that built it. Build the Windows archive on Windows.

## GitHub Actions

| Workflow | What it does |
| --- | --- |
| `build-windows.yml` | Builds the frontend, the PlatformIO toolchain archive and `velxio.exe`. Smoke-tests `status`, compiles a sketch for Uno, Pico and ESP32 plus a PlatformIO project folder with the bundled PlatformIO, starts the exe headless, checks `/api/local/status` (including bundled PlatformIO platforms) and `/editor`, and uploads the `velxio.exe` artifact. |
| `Backend Unit Tests` (`backend-unit-tests.yml`) | Runs upstream unit tests (`test/backend/unit/`) and the fork's local runtime tests (`backend/tests/test_local/`). |
| `Screenshots` (`screenshots.yml`) | Starts the app, captures `docs/screenshots/*.png` with Playwright, uploads the artifact and commits the images with `[skip ci]`. |
| `Release` (`release.yml`) | Runs when a check workflow completes on `main`, or by hand (`workflow_dispatch`). When every check for the commit passed, it downloads `velxio.exe` from that commit's `build-windows` run, bumps the patch version (`v3.0.6` → `v3.0.7`), tags the commit and publishes a GitHub release with the exe attached. |

The first release (`v3.0.7`) was created by hand with `workflow_dispatch`. After that, every green `main` commit creates the next release automatically.

## Limitations

- The PlatformIO toolchain archive is large (several GB); the executable is about the same size. First start needs time and disk space to extract it. It is larger than the old Arduino-only bundle because PlatformIO ships its own toolchains.
- Only compilers for the host system are bundled (Windows binaries in `velxio.exe`).
- PlatformIO limits are listed in [docs/PIO.md](docs/PIO.md#what-will-not-work): only `framework = arduino`, only `atmelavr` / `espressif32` / `raspberrypi` bundled, one env at a time, no offline registry libraries, no SPIFFS/`data/` flash, no `extra_scripts`, no WiFi SSID rewrite.
- ESP-IDF C projects and the QEMU-based Raspberry Pi Linux emulation still need their own external files; they are not part of the bundle.
- ESP32 simulation needs the optional QEMU adapter files (see above); without them ESP32 sketches compile but cannot run.
- The exe is unsigned. Windows SmartScreen may ask for confirmation the first time.
- The bundled PlatformIO platforms and their versions are in `manifest.json`; run `velxio pio status` to see them.

## Modified and added files (AGPLv3 notice)

This fork changes the upstream project. The main additions and changes are:

- `backend/app/local/*` — local runtime (SQLite store, datasheet cache, AI proxy, adapters, web sockets hook, MCP tools, CLI, `toolchains.py`, `pio.py`).
- `backend/app/api/routes/compile.py`, `backend/requirements.txt` — PlatformIO-first compile path and PlatformIO Core dependency.
- `backend/app/main.py`, `backend/app/api/routes/simulation.py`, `backend/app/mcp/server.py` — local hooks.
- `frontend/src/localOverlay/*`, `frontend/src/lib/localCatalog.ts`, `frontend/src/services/localService.ts`, `frontend/src/utils/localExports.ts`, `frontend/src/components/velxio-components/LocalPartElement.ts`, `frontend/src/main.tsx`, `frontend/src/App.tsx`, `frontend/src/components/ComponentPickerModal.tsx` — unlock overlay and local panel.
- `packaging/velxio.spec`, `packaging/build_toolchains.py`, `build-exe.ps1`, `build-exe.sh` — single-file build and toolchain bundling.
- `scripts/capture-screenshots.cjs`, `docs/screenshots/*`, `docs/PIO.md`, `.github/workflows/build-windows.yml`, `.github/workflows/backend-unit-tests.yml`, `.github/workflows/screenshots.yml`, `.github/workflows/release.yml`.
- `frontend/src/data/examples-local-unlocked.ts`, `docs/gifs/*`, `scripts/capture-gifs.cjs`, `frontend/src/simulation/gated/index.ts`, `frontend/src/simulation/buses/workerI2cModels.ts`, `frontend/src/simulation/Esp32Bridge.ts`, `backend/app/services/esp32_i2c_slaves.py`, `backend/app/services/esp32_worker.py`, `backend/app/services/esp32_lib_manager.py`, `backend/app/api/routes/simulation.py` — unlocked example circuits, BME280 I2C model, pre-Run pin/ADC replay, optional instruction-driven clock, and the README GIF recorder.
- `backend/tests/test_local/*` — tests for the local runtime, toolchains and PlatformIO import/compile.

All modified files remain under the GNU Affero General Public License v3.0. See [LICENSE](LICENSE) and [THIRD_PARTY.md](docs/THIRD_PARTY.md) for details.

## Credits

- Original Velxio project: [davidmonterocrespo24/velxio](https://github.com/davidmonterocrespo24/velxio) — AGPLv3; this fork follows the same license.
- PlatformIO Core and its platforms belong to PlatformIO Labs and their vendors: Arduino (AVR), Earle Philhower (arduino-pico), Espressif (arduino-esp32).

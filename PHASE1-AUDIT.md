# Phase 1 Audit — Velxio Unlocked Single-EXE Fork

Commit audited: `6eb5ace` (shallow clone, 2026-12-22). Repo size: 190 MB.

## 1. Frontend, Canvas & Paywall Audit

### Stack and build
- React 19 + Vite 7 + TypeScript 5.9; Monaco editor, Zustand 5, avr8js 0.21, rp2040js 1.4.3, @wokwi/elements 1.9.2 (all from npm).
- Build: `npm run build` = metadata + SVGs + sitemap + `tsc -b` + vite + prerender. `build:docker` skips `tsc` (known pre-existing TS errors in wokwi JSX typings and `@monaco-editor/react`).
- Output: `frontend/dist` (static SPA). API base is chosen in `src/lib/apiBase.ts`.
- `@pro` alias resolves to `src/__pro_stub__/index.ts` (`mountPro = () => {}`). The real overlay (`velxio-prod`) is private and not in this repo. `VITE_PRO_BUILD` never set here.

### Gate seams (frontend)
| Seam | File | OSS default | Effect |
|---|---|---|---|
| `isProBoardKind` + `installBoardGateImpl` | `lib/proBoardGate.ts` | allow | Badge + upgrade prompt for STM32 / Pi Linux boards |
| `ONLINE_ONLY_BOARD_ADS` (17 entries) | `lib/onlineOnlyBoards.ts` | ads show | Picker cards that link to `velxio.dev` |
| `ONLINE_ONLY_COMPONENT_ADS` (91 entries) | `lib/onlineOnlyBoards.ts` | ads show | Picker cards "available in the online editor" |
| `ProBadge` | `components/ComponentPickerModal.tsx:1005` | shown | Gold "PRO" pill for STM32/Pi |
| `installSdCardUploadGate` | `lib/proSdCardGate.ts` | allow | microSD upload gate when overlay present |
| `installWebFlashImpl` / `installHardwareFlashGate` | `lib/proWebFlash.ts` | — | Web/hardware flash hooks |
| `installSerialTxInterceptor` | `lib/proHardwareSerial.ts` | — | Hardware serial capture |
| `registerProBoards` / `proBoardRegistry.ts` | `lib/proBoardRegistry.ts` | empty | Hosted board definitions |
| `registerProRoutes` | `lib/proRoutes.ts` | empty | `/account`, `/login`, `/admin` … |
| `registerSessionCheck` | `lib/proSession.ts` | no-op | Session refresh |
| `installSaveActionImpl` | `lib/proSaveAction.ts` | download `.vlx` | Save button |
| `galleryLibrariesGate` | `services/galleryLibrariesGate.ts` | — | Gallery library gate |

No literal "ONLINE ONLY" string exists in `frontend/src`. The visible locks are: the picker ad cards ("available in the online editor"), the gold `ProBadge` (title: "Pro board — you can place and wire it; running it depends on your plan"), and the backend `PRO_BOARD_MESSAGE` ("STM32 and QEMU-emulated Linux boards … are Velxio Pro features"). README/docs label STM32, Pi Linux, ESP32-C6, partner boards and branded boards "Online only".

### Paywalled / gated inventory (108 ads)
- **Boards (17):** esp32-s3-eye, esp32-c3-lcdkit, esp32-c6, esp-vocat, esp32-p4, esp32-p4-preview, esp-sensairshuttle, m5stack-core, cardputer-adv, pimoroni-pico-plus-2w, galactic-unicorn, stellar-unicorn, badger-2350, xiao-esp32s3-sense, xiao-esp32c6, xiao-rp2040, unihiker-m10.
- **Sensors (from the 91 component ads):** SCD41, BME688, BME280, DS18B20, MAX6675, MAX31856, MAX31865, MCP3008, MCP4725, PCM5102A, BH1750, INA219, INA226, MAX30102, PH-4502C, YF-S201, YF-S402C, RC522, NRF24L01, SIM800L, MQ7-CO, AD8232 ECG, capacitive soil, industrial pH, line tracker, URM09, URM37, C4001 mmWave, HuskyLens, DF2301Q voice, PAG7660 gesture, Pi camera.
- **Other gated parts:** encoder wheel, RGB encoder, 7-seg TM1637, MAX7219, ST7735, ST7789, OLED 128x32/72x40, ILI9341/ILI9488 touch, several motors/drivers (DC motor, gear motor, DRV8833, L298N, BTS7960, TB6612, L9110S, ULN2003/2803, 28BYJ48, ESC, servo-360), heaters, SSR, fuses, level shifter, buck, batteries, bus bars, terminal blocks, expanders (MCP23017, 74HC165, 74HC4067, CD4051, CD4017, 74HC138, 74LS47, CD4511, CD4094), opto 6N137, 74HCT125, EEPROMs 24C01/24LC256, speaker, MAX98357A, reSpeaker Lite, M5Stack Chain matrices, round display.

### Canvas / wiring (must be preserved)
- Wire system: `store/useSimulatorStore.ts` (components + wires), orthogonal routing in SVG, 20px snap, pin coordinates from `element.pinInfo` of Web Components (`utils/pinPositionCalculator.ts`), `BoardOnCanvas.tsx` `BOARD_SIZE` table.
- Components: `ComponentRegistry` from committed `public/components-metadata.json` (158 entries) + component SVGs in `public/component-svgs` + board SVGs in `public/boards`.
- Project JSON: `.vlx` (`utils/vlxFile.ts`), no server state in OSS.
- Component hover docs: Markdown in `components/component-docs/<category>/<id>.md` (only 3 files: dht22, hc-sr04, ntc-temperature-sensor). No PDF datasheets.

## 2. Backend, Simulation & Hardware Audit

### Backend (Python 3.12, FastAPI, stateless)
Routes (`backend/app/api/routes`):
- `/api/compile` (sync `/`, async `/start` + `/status/{job}`, `/boards`, `/ensure-core`, `/setup-status`) — arduino-cli for AVR/RP2040, ESP-IDF v5.5.4 for ESP32 family.
- `/api/compile-chip` (C → WASM custom chips), `/api/compile-rom`.
- `/api/libraries` (arduino-cli search/install/uninstall/list), `/api/micropython-libs`.
- `/api/intellisense`, `/api/flash`.
- `/api/simulation/ws/{client_id}` (WebSocket).
- `/api/gateway` (IoT HTTP proxy to emulated ESP32 servers), `/api/news/feed` (proxies velxio.dev news; `VELXIO_NEWS=off` disables).
- MCP: `backend/app/mcp/server.py` (compile, run, import/export Wokwi JSON, create/update circuit, generate code), `mcp_server.py` (stdio), `mcp_sse_server.py` (SSE).

Dependencies: fastapi 0.115, uvicorn 0.32, websockets, pydantic, httpx, mcp<2, esptool, wasmtime, zstandard. No DB, no auth. Empty `database/` package. Optional extension packages `app.pro` and `app.pro_boards` are loaded with `try/except ImportError` and are absent.

### Simulation engines
- **AVR (Uno, Nano, Mega, ATtiny85):** browser, avr8js.
- **RP2040 (Pico, Pico W):** browser, rp2040js. Pico W WiFi bridge handler exists only in the overlay.
- **ESP32 / S3 / C3 / CAM:** backend worker (`esp32_lib_manager`) dlopens `libqemu-xtensa.so` / `libqemu-riscv32.so` + ROM bins; falls back to `esp_qemu_manager` subprocess. I2C/SPI/UART bus tables, matrix keypad, IR, DHT22, pad model, custom-chip WASM runtime (wasmtime), camera frame injection.
  - QEMU files are **not in repo** (`prebuilt/qemu/` empty). `Dockerfile.standalone` fetches them from `https://velxio.dev/api/pro/license/downloads` (needs `VELXIO_LICENSE_KEY`) or `QEMU_RELEASE_URL` or a local drop-in. `docs/BUILD-QEMU.md`: source tarball is also on the gated endpoint; upstream `lcgamboa/qemu` lacks needed machines/devices (`esp32s3-picsimlab`, `esp32s3_gpspi.c`, `esp32_ov2640.c`, …).
- **STM32 (Blue/Black Pill, F4 Discovery, Olimex, Netduino):** frontend `Stm32Bridge.ts`; backend worker `stm32_worker.py` exists in OSS but the manager depends on absent `app.pro_boards`; requires `libqemu-arm` binary.
- **Raspberry Pi Linux (Zero–5):** frontend `RaspberryPi3Bridge.ts`; backend `app.pro_boards` absent; requires QEMU ARM system binary + multi-GB boot images.
- **Analog:** ngspice WASM (`public/wasm/ngspice-interactive`, lazy ~39 MB), `useElectricalStore`, SPICE netlist builder.
- **Custom chips:** C → WASM compile in backend, run in browser (`simulation/customChips`), gallery in `components/customChips/examples`.

### Sensors modelled in OSS
- Frontend parts: tilt, NTC, photodiode, gas (MQ), flame, heartbeat (PPG waveform), big/small sound, PIR, HC-SR04, relay, stepper, NeoPixel/ring/matrix, DHT22, HX711, IR receiver/remote, MPU6050/9250 (full register map + DMP images), BMP280, DS1307, DS3231, PCF8574, SSD1306, LCD1602/2004 I2C, microSD, GPS NEO-6M.
- Compiled C models in `simulation/buses/models`: bmp280, ds1307, ds3231, mpu6050, microsd (+ JSON manifests, `i2cModelBytes.generated.ts`).
- Backend Python twins: `esp32_i2c_slaves.py` (MPU6050, BMP280, DS1307, DS3231), `wasm_i2c_models.py`.
- None of the 91 gated components have simulation models in OSS. They exist only as picker ads.

### Time caps / telemetry / cloud calls
- No runtime time caps or 100 MB limits in OSS code (those live in the private overlay/billing). The only cloud calls are `/api/news/feed` (velxio.dev proxy, opt-out), `/metrics/run` (overlay-only, 404 in OSS), QEMU licence download at build time, and vendor docs links. VS Code extension (`vscode-extension/`) has its own licence gate.

## 3. Packaging & Single-EXE Audit

- Frontend: static `frontend/dist` after `npm run build:docker`.
- Backend runtime: Python 3.12 + pip deps + `arduino-cli` (AVR, rp2040, ATTinyCore) + ESP-IDF v5.5.4 + arduino-esp32 3.3.10 (multi-GB) + Emscripten for custom chips (maps to `emcc`, check) + wasmtime + QEMU `.so` libs.
- Existing Docker: multi-stage `Dockerfile.standalone`, nginx serves dist and proxies `/api` + `/api/simulation/ws` on port 80.
- Required in the .exe: Python runtime + backend app, frontend dist, local SQLite (WAL), datasheet cache, compat layer for `/api` + WS on one local port, toolchain manager (first-run extraction under `%LOCALAPPDATA%\velxio`).
- Sandbox limits: Linux x86_64, 4 GB RAM, no Docker, no `arduino-cli`, no Rust/Go toolchain installed, no Windows runner. Cross-building and running a real Windows `.exe` cannot be verified here; need to agree on the build/verification route.

## 4. Proposed Architecture (single .exe)
- **Keep the Python FastAPI backend** (rewriting 8k-line ESP-IDF compiler + QEMU workers + WASM chip runtime in Rust/Go would lose fidelity and multiply risk). Package with PyInstaller (onedir inside, onefile outer or onefile) into `velxio.exe`.
- Add a thin launcher (inside the exe or small Go/Rust wrapper) that: creates `%LOCALAPPDATA%\velxio`, extracts bundled tools on first run, runs FastAPI + static frontend on one port, opens the browser, exposes headless `--headless` / CLI subcommands.
- **Local SQLite (WAL)** replaces the overlay for: projects (private/unlisted/public, unlimited size), custom libraries (`.zip`), My Chips (C/WASM), datasheet cache/index, settings/API keys.
- **Unlock layer:** remove `ONLINE_ONLY` ads and `ProBadge`; register the gated parts as real components in `ComponentRegistry` with the same ids, metadata, SVGs and simulation models; install permissive gate impls; replace the pro overlay seams with a local implementation (`src/localOverlay/`) mounted at boot.
- **Adapters:** `runtime/adapters/` with a manifest for QEMU/vendor binaries and optional `app.pro_boards` + `app.pro` compatible packages, auto-detected at startup. No closed-source material in the repo.
- **Datasheet downloader:** manifest of MCU/sensor datasheet URLs with SHA-256, CLI (`velxio datasheet fetch|list|verify`), API (`/api/datasheets/...`), UI panel button in the component info panel, disk cache + SQLite index, offline reuse.
- **BYOK AI + MCP:** local provider adapter (OpenAI-compatible base URL + key from settings, Ollama/local), local MCP server exposing canvas/code/build/datasheet/serial tools.
- **Build script:** `build-exe.ps1` (+ `Makefile`) reproducible on Windows; Linux equivalent produces a Linux binary for sandbox verification.

## 5. Open questions (consolidated)
See the chat message for the numbered questions.

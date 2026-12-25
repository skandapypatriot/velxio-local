# PlatformIO projects in Velxio Local

Velxio Local is **PlatformIO-first**. You edit code in VS Code (or any editor)
in a normal PlatformIO project. Velxio imports that folder, compiles it with
PlatformIO, and runs the firmware in the browser simulator.

## Workflow (VS Code + browser)

1. Open your PlatformIO project in VS Code. It has `platformio.ini`, `src/`,
   maybe `lib/` and `include/`.
2. Start `velxio.exe` and open the editor.
3. Open the **Local** panel → **Projects** → **Import PlatformIO project**.
   - *Folder path*: enter the project folder, for example
     `C:\Users\you\Documents\PlatformIO\Projects\blink`.
   - Or upload a `.zip` of the project.
4. Velxio reads `platformio.ini`, lists the environments, picks `default_envs`
   (or the environment you type), and loads the files and board on the canvas.
   It also shows what it cannot simulate.
5. Edit the code in **VS Code** and save.
6. Click **Run** in the browser. Velxio builds the folder on disk with
   `pio run -d <folder> -e <env>` and loads the new firmware.

Because the folder is compiled in place:

- Your VS Code edits are compiled without copying files into the browser.
- PlatformIO's own `.pio/build/<env>` cache is reused. Unchanged files are not
  rebuilt.
- If `.pio/build/<env>/firmware.*` is newer than every source file, Velxio
  skips `pio` completely and returns the existing firmware.
- If you already built the project in VS Code, the browser **Run** uses that
  build and does not compile again.

Use the Flash dialog to build for a real board: simulator-only flags are not
added then.

## Compiler selection

`backend/app/local/pio.py` finds PlatformIO in this order:

1. `VELXIO_PIO_BIN` — path to a `pio` executable.
2. A PlatformIO already on this computer: `pio` / `platformio` on `PATH`, or
   the standard `~/.platformio/penv` install. Its platforms, packages and
   `.pio` caches are used as they are.
3. The PlatformIO Core bundled in `velxio.exe` with its own core folder under
   `<data_dir>/tools/toolchains/platformio`. Bundled platforms:
   `atmelavr`, `espressif32`, `raspberrypi`.

When a PlatformIO project is imported, this PlatformIO is used even if the
project lives outside the data folder; nothing is copied and your
`platformio.ini` is not modified. Simulator-only compiler flags are passed
through the `PLATFORMIO_BUILD_FLAGS` environment variable.

For ordinary sketches (no `platformio.ini`), the bundled PlatformIO also
compiles when it is present (set `VELXIO_PIO_FIRST=1` in a source checkout to
force it). Otherwise the legacy compiler path is still available.

## Board mapping

| PlatformIO platform | PlatformIO board | Velxio board | FQBN |
| --- | --- | --- | --- |
| `atmelavr` | `uno` | Arduino Uno | `arduino:avr:uno` |
| `atmelavr` | `nanoatmega328` | Arduino Nano | `arduino:avr:nano:cpu=atmega328` |
| `atmelavr` | `megaatmega2560` | Arduino Mega | `arduino:avr:mega` |
| `raspberrypi` | `pico` | Raspberry Pi Pico | `rp2040:rp2040:rpipico` |
| `raspberrypi` | `pico_w` | Raspberry Pi Pico W | `rp2040:rp2040:rpipicow` |
| `espressif32` | `esp32dev`, `esp32doit-devkit-v1` | ESP32 DevKit | `esp32:esp32:esp32` |
| `espressif32` | `lolin32` | Wemos Lolin32 Lite | `esp32:esp32:lolin32-lite` |
| `espressif32` | `esp32cam` | ESP32-CAM | `esp32:esp32:esp32cam` |
| `espressif32` | `esp32-s3-devkitc-1` | ESP32-S3 DevKit | `esp32:esp32:esp32s3` |
| `espressif32` | `esp32-c3-devkitm-1` | ESP32-C3 DevKit | `esp32:esp32:esp32c3` |
| `espressif32` | `arduino_nano_esp32` | Arduino Nano ESP32 | `esp32:esp32:nano_nora` |
| `espressif32` | `seeed_xiao_esp32s3` | XIAO ESP32-S3 | `esp32:esp32:XIAO_ESP32S3` |
| `espressif32` | `seeed_xiao_esp32c3` | XIAO ESP32-C3 | `esp32:esp32:XIAO_ESP32C3` |

## Firmware formats

| Family | PlatformIO output used | Velxio result |
| --- | --- | --- |
| AVR | `.pio/build/<env>/firmware.hex` | `hex_content` |
| RP2040 | `firmware.bin` and `firmware.uf2` | `binary_content` (base64 `.bin`) and `uf2_content` |
| ESP32 / S3 / C3 | `bootloader.bin` + `partitions.bin` + `firmware.bin` | merged flash image in `binary_content` |

Simulator builds add:

- RP2040: `-DSerial=Serial1` (same as the legacy compiler).
- ESP32: `-DARDUINO_ESP32_LCGAMBOA=1 -DBitOrder=uint8_t` (same as the legacy
  compiler).

Hardware builds (`for_hardware=True`, Flash dialog) do not add them.

## API, CLI and MCP

HTTP routes (mounted under `/api/local`):

- `GET  /pio/status` — PlatformIO source, platforms, supported boards.
- `POST /pio/import` — JSON `{ "path": "C:/code/project", "env": "uno", "save": true }`,
  JSON `{ "files": [...] }`, or a raw `application/zip` body.
- `POST /pio/compile` — JSON `{ "project_id": "...", "env": "uno", "force": false }`
  or `{ "path": "..." }`.

CLI:

```text
velxio pio status
velxio pio import C:\code\my-project --env esp32dev
velxio pio compile C:\code\my-project -o out.hex
velxio compile C:\code\my-project --env uno
velxio compile blink.ino --board esp32:esp32:esp32 -o out.hex
```

`velxio compile <file>` also detects a PlatformIO project when the sketch is
inside one (it finds the nearest `platformio.ini`).

MCP tools (for AI agents):

- `pio_status`
- `import_platformio_project(path | files, env, name, save)`
- `compile_platformio_project(project_id | path, env, force)`
- `build_circuit(...)` — the agent builds the circuit (components, wires,
  files), saves it as a local project, compiles the firmware and returns the
  simulation snapshot.

## What will not work

These limits are also returned in `limitations` by the import endpoints.

1. **Non-Arduino frameworks.** `framework = espidf`, `zephyr`, `mbed` or a
   bare-metal framework cannot be built. Only `framework = arduino` is
   supported. Pure ESP-IDF C projects still need an external ESP-IDF install.
2. **Other platforms.** Only `atmelavr`, `espressif32` and `raspberrypi` are
   bundled. STM32, nRF52, Teensy, RP2350 (`rp2350` boards), SAMD, megaAVR and
   other platforms are imported as files but cannot be built unless you have a
   system PlatformIO with that platform installed. A system PlatformIO CAN
   build them; Velxio can still only simulate boards that have a Velxio
   emulator (AVR, RP2040, ESP32 family). STM32 and Raspberry Pi Linux boards
   need their QEMU adapter files.
3. **Unmapped board names.** A board id that is not in the table above is not
   placed on the canvas. Many boards share a chip (for example other ESP32
   dev boards); add a mapping in `backend/app/local/pio.py` if needed.
4. **One environment at a time.** A `platformio.ini` with several `[env:*]`
   sections imports and builds only one environment (the chosen one, or the
   first `default_envs` entry). Pass `env` to select another.
5. **`lib_deps` libraries.** The bundle has no PlatformIO registry libraries.
   PlatformIO downloads them on build when the registry is reachable (and
   keeps them in its cache). Offline, only libraries in `lib/` (or already in
   the PlatformIO cache) work.
6. **PlatformIO options not simulated.** `extra_scripts`, custom board JSONs
   in `boards/`, `build_src_filter`, custom linker scripts, `upload_*` and
   `monitor_*` options are not used by the simulator. `src_dir`, `lib_dir`,
   `include_dir`, `build_flags`, `lib_deps` and `board_upload.flash_size` are
   honoured because PlatformIO runs the real build.
7. **Boards with multiple environments / `extends`** are parsed, but `${...}`
   interpolation for complex cases may stop at the first unknown reference.
8. **SPIFFS/LittleFS data and OTA** folders are not flashed into the simulated
   board. `data/` files are shown as a limitation on import.
9. **WiFi credentials.** The ESP-IDF compiler rewrites SSIDs for the simulated
   access points. A PlatformIO build uses the SSIDs written in the source, so
   WiFi sketches must connect to one of the emulated networks
   (`Velxio-GUEST`, `PICSimLabWifi`, `Espressif`, `MasseyWifi`) or to a
   network the emulator offers.
10. **RP2040 PIO state machines** (the RP2040 hardware PIO, unrelated to
    PlatformIO) are only partly emulated. Libraries that depend on exact PIO
    timing can fail. RP2350 (Pico 2) is not supported by the bundled PIO
    platform version.
11. **ESP32 emulator adapter.** ESP32 simulation still needs the Velxio QEMU
    adapter files (see README). Compilation works without them; running the
    emulator does not.
12. **Build speed.** The first build for a platform creates PlatformIO's
    `.pio/build/<env>` folder and compiles the Arduino framework once (tens of
    seconds). Later builds are incremental.

## Bundling

`packaging/build_toolchains.py` builds the archive:

- installs `atmelavr`, `espressif32`, `raspberrypi` with
  `python -m platformio pkg install -g -p <platform>` into a private
  `PLATFORMIO_CORE_DIR`;
- runs a tiny warm-up build for each board family (`uno`, `esp32dev`,
  `esp32-s3-devkitc-1`, `esp32-c3-devkitm-1`, `pico`) so frameworks and
  toolchains are downloaded;
- trims GDB/OpenOCD packages and download caches;
- writes `manifest.json` (version 2) and zips the result to
  `runtime/toolchains/toolchains.zip`.

Inside the executable, PlatformIO Core is run in-process as
`velxio _pio ...`, and its SCons build step runs as
`velxio <path/to/scons.py> ...` (the exe sets `PYTHONEXEPATH` to itself).
That is how the bundled toolchain works without a separate Python install.

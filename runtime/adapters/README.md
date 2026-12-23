# Runtime adapters (optional hardware engines)

The local build bundles no closed-source or licence-gated emulator binaries.
Adapters let you add your own emulator libraries/binaries without changing
Velxio code. Nothing here is a paywall: if an adapter is missing, the server
answers with a clear `adapter_missing` message that names the files to add.

## Where to drop files

The runtime reads adapters from the user data directory:

- Windows: `%LOCALAPPDATA%\velxio\adapters\`
- Linux: `~/.local/share/velxio/adapters/`
- Override: set `VELXIO_ADAPTERS_DIR=/path/to/adapters`

Layout:

```
adapters/
  qemu/
    libqemu-xtensa.dll        (or .so / .dylib)
    libqemu-riscv32.dll
    esp32-v3-rom.bin
    esp32-v3-rom-app.bin
    esp32c3-rom.bin
    esp32s3_rev0_rom.bin
  stm32/
    libqemu-arm.dll           (optional STM32 adapter)
  pi/
    qemu-system-aarch64.exe   (optional Raspberry Pi adapter)
    *.img / *.qcow2 / *.zst
```

Environment overrides: `VELXIO_QEMU_PATH`, `QEMU_ESP32_LIB`, `QEMU_RISCV32_LIB`.

Optional Python adapter packages (installed into the backend environment, not
shipped here): `app.pro_boards` (board engines) and `app.pro` (frontend/back
hooks). They are detected at startup and reported by `GET /api/local/adapters`
and the `velxio adapters` command.

## Manifest convention

`manifest.example.json` shows the expected file names. A `manifest.json` in
this folder is documentation only; detection is by file name in the folders
above.

## Supported adapter hooks

| Hook | Module | Behaviour |
|---|---|---|
| WS simulation interception | `app.local.adapters.install_ws_handler` | STM32 / Pi messages return `adapter_missing` with instructions |
| ESP32 start check | `app.api.routes.simulation` | Uses `board_access.PRO_BOARD_MESSAGE` from adapters |
| Board gate text | `board_access.PRO_BOARD_MESSAGE` | Replaced at startup with neutral "not installed" text |
| Datasheet mirror | `manifest.local.json` in datasheet cache | Override URLs / add documents |

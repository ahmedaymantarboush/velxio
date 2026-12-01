# Browser end-to-end runs against the real UI

Drives the live app (backend + vite frontend) in headless Chrome with
puppeteer-core and a system Chrome. Used to verify the ESP32-S3 QEMU lane,
the new parts (SH1106, PN532/NTAG215, INMP441, MAX98357A, OV2640, RCD1027)
and the I2S / LCD_CAM / S3-I2C patched library end to end.

## Prerequisites

1. A patched `libqemu-xtensa` (I2S + lcd-cam + S3 I2C, see
   `qemu-patches/README.md`, "Current combined build") plus the ROM files
   beside it (`esp32s3_rev0_rom.bin`, `esp32-v3-rom.bin`), and
   `libfdt.so.1` / `libslirp.so.0` on `LD_LIBRARY_PATH`.
2. Backend:
   `QEMU_ESP32_LIB=/path/libqemu-xtensa.so VELXIO_QEMU_I2S_LIB=/path/libqemu-xtensa.so LD_LIBRARY_PATH=/path/libs uvicorn app.main:app --port 8001`
3. Frontend: `npm install --legacy-peer-deps` (npm 10.9.9 crashes on the
   vitest peer set with "Cannot read properties of null (reading
   'edgesOut')" without the flag), then `npx vite --port 5173`.
4. `npm i puppeteer-core` in this directory.

## Compiler stub

These runs use prebuilt ESP-IDF images from `esp32s3-i2s-fixtures/out/`
(the toolchain is not installed in the sandbox), so the script intercepts
`POST /compile/start` and `GET /compile/status/<id>` in the page and returns
the fixture's merged 4 MB flash image as the build result. Everything else
(QEMU, the .so, the part models, the UI) is real.

## Scripts

- `place-and-wire.mjs` — opens the editor, adds the ESP32-S3 DevKit and the
  seven parts from the palette, drags them apart and wires them by clicking
  pin squares (`[data-pin-overlay]`, which only render while a component is
  hovered).
- `run-fixture.mjs` — imports `project.vlx` through the toolbar's file input
  (real `.vlx` import path, including the "Load project?" confirm), presses
  Run and screenshots the canvas and the serial panel.
  `FIXTURE=<path to *.flash.bin> node run-fixture.mjs`.
- `project.vlx` — ESP32-S3 DevKit plus the seven parts, 37 wires, GPIOs
  matching the fixture tables (SH1106/PN532 on SDA8/SCL9, INMP441
  SCK15/WS16/SD17, MAX98357A BCLK5/LRC6/DIN7, OV2640 XCLK15 SIOD4 SIOC5
  VSYNC6 HREF7 PCLK13 D0-D7 = 11,9,8,10,12,18,17,16, RCD1027 +GPIO4).

## Verified so far (Dec 1, 2026)

- `sh1106.flash.bin`: serial `SH1106_ALIVE n=8..14 errs=0`, OLED renders the
  fixture pattern. With the board unwired the same image prints
  `ESP_ERR_INVALID_STATE` NACKs, so the run proves the I2C path.
- `pn532_ntag.flash.bin`: PN532 answers on 0x24 with no I2C errors but the
  firmware stays on `PN532_NO_TAG` — the canvas NTAG215 is not presented to
  the reader yet.

- `cam_ov2640_i2c0.flash.bin`: boots with SCCB on SDA4/SCL5 (the `ov2640_1`
  entry in the ws `bus_map` confirms the bus), then loops
  `CAM_FRAME_FAIL / cam_hal: Failed to get frame: timeout`. No host frame is
  pushed into the sensor; Chrome was started with
  `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` and the
  first button matching /camera|webcam/ was clicked, which is not the
  per-part feed. Use the OV2640's own camera control
  (components/simulator/ComponentCameraToggles.tsx) next.
- `pn532_ntag.flash.bin`: PN532 answers on 0x24 with no I2C errors, firmware
  stays on `PN532_NO_TAG`. `start_esp32` carries the reader in `bus_map`
  (`{"owner":"pn532_1","sda":8,"scl":9,"addresses":[36]}`), and the tag part is
  mounted before Run, so the attach-time `cardsOnAir()` snapshot should carry
  it. An `nfcAir.onCardsChanged` notifier plus an `updateWorker({cards})`
  refresh in Pn532Part did not change the result and was reverted; next step is
  to log the i2c-slave record actually sent for `pn532_1` and, if `cards` is
  populated there, look at the worker twin (backend
  `esp32_i2c_slaves.py` Pn532Card / InListPassiveTarget).

- `tx_sine_16.flash.bin`: serial `I2S_TX_OK bytes_written=1536000 first_L=-4973
  first_R=-9635`, MAX98357A on the canvas with its SPK control. The real
  ESP-IDF `i2s_std` driver clocks samples out through the patched library.
- `cam_ov2640_i2c0.flash.bin` against the standalone OV2640 part:
  `CAM_INIT_OK pid=0x0026` (SCCB works) then `CAM_FRAME_FAIL` — the part has
  no host frame source: no header camera toggle is registered for it
  (`cam titles: []` in the run), only for a board's built-in camera.
- With the ESP32-S3-CAM board (develop 72d19ac) the header toggle does exist
  and streams (`Streaming webcam (253 frames, last=3.8 KB (q=0.60))`), but the
  fixture prints `CAM_INIT_FAIL err=0x106` on both `cam_ov2640.flash.bin` and
  `cam_ov2640_i2c0.flash.bin`: the sensor is not answering at 0x30 on the
  board's pins, which are being reworked for the real hardware.
- develop 72d19ac threw `ReferenceError: boardKind is not defined` on mount
  (SimulatorCanvas remoteBoards filter had a bare `boardKind`), which blanked
  the whole editor. Fixed on this branch.

- N16R8 / 'opi' (item 2) is settable from the UI: board dock gear -> "Board
  settings" -> "Board Options..." -> Flash Size "16MB (128Mb) - experimental"
  and External PSRAM "OPI PSRAM" -> Apply. `~/work/e2e/opi.mjs` does it and
  then runs a fixture.

## Open

- N16R8 / 'opi' board option not exercised (`.vlx` carries no `boardOptions`).
- I2S fixtures not yet asserted in the UI; cam_ov2640 needs
  `--use-fake-device-for-media-stream` and the Camera toggle.
- After a `.vlx` import the canvas does not refit (the imported board sits
  half off the left edge) and the code pane stays blank until a re-render.

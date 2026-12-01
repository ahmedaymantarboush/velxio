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

## Open

- N16R8 / 'opi' board option not exercised (`.vlx` carries no `boardOptions`).
- I2S fixtures not yet asserted in the UI; cam_ov2640 needs
  `--use-fake-device-for-media-stream` and the Camera toggle.
- After a `.vlx` import the canvas does not refit (the imported board sits
  half off the left edge) and the code pane stays blank until a re-render.

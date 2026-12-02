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

All runs: real backend (patched libqemu sha256 5574f436...) + vite frontend,
headless Chrome with `--use-fake-device-for-media-stream`, compile seam
returning the fixture flash image. Start the backend on port 8001 with
`LD_LIBRARY_PATH` containing libfdt.so.1/libslirp.so.0, `QEMU_ESP32_LIB`,
`VELXIO_QEMU_PATH`; without the libs the worker stalls silently.
Generic runner: `FIXTURE=<flash.bin> PROJECT=<vlx> TAG=<shot> RE=<serial regex> [CAM=1] node runFx.mjs`
(screenshots land in /downloads/shots; copies in `shots/`).

| Area | Fixture / script | Result | Screenshot |
|---|---|---|---|
| SH1106 | `sh1106.flash.bin` | `SH1106_ALIVE errs=0`, OLED renders; unwired image NACKs | |
| PN532 + NTAG215 (develop 664bbbdb) | `pn532_ntag.flash.bin` | `PN532_TAG uid=04a1b2c3d4e5f6`, NTAG_VERSION, page 4 read, page 5 write + readback `deadbeef` | shots/100-nfc-develop.png |
| INMP441 | `rx_mic.flash.bin` | `I2S_RX blk=544..550` 24-bit sine samples (peak ~594k) from the fake mic | shots/101-inmp441.png |
| MAX98357A (I2S TX) | `tx_sine_16.flash.bin` | `I2S_TX_START bits=16 rate=16000 bclk=5 ws=6 dout=7`, then `I2S_TX_OK` every second (bytes_written 64512 -> 320512, 16 kHz stereo) | shots/103-max98357a.png |
| OV2640 part + canvas camera | `cam_ov2640_i2c0.flash.bin`, `runFx.mjs CAM=1` | `CAM_FRAME_FAIL` until the part's Camera control is on ("OV2640: your webcam is on"), then `CAM_FRAME n=2.. 320x240 jpeg_soi=ffd8`, CRCs change | shots/102-ov2640-part.png |
| OV3660 on S3-CAM | `cam_ov3660.flash.bin`, `cam3660shot.mjs` | board camera auto-streams, JPEG frames `ffd8`, 3.8-4.6 KB | shots/80-ov3660.png |
| microSD (removable card) | `sdmmc_fat_esp32s3.flash.bin`, `sdReadback.mjs`, `sdRun.mjs`, `sdEject.mjs` | 16 MB card: `SDF_MOUNT_OK cap_sectors=32768`, `SDF_RW_OK`, HELLO.TXT (24 B) listed in the panel; ejected = no `if=sd`, mount fails | shots/90-sd-readback.png, shots/60-sd-run.png |
| RCD1027 on AVR | `avrMotor.mjs` (repo hex) | rpm 0 / 2846 / 5692 / 8494 / 11340 across duty 0..255 | shots/62-motor-running.png |
| RCD1027 on S3 LEDC | `ledc_motor.flash.bin`, `pwmSteps.mjs` | GPIO5 20 kHz 10-bit: 0%=0, 25%=3059, 50%=6120, 75%=9179, 100%=12227 rpm | shots/94-pwm-25.png, shots/94-pwm-100.png |

Notes: with the camera fixtures the RCD1027 on GPIO4 shares the SCCB pin and
reads a nonzero idle rpm; use `project-s3motor.vlx` flow (motor on GPIO5) for
the motor proofs.

## ESP32-S3-CAM header vs the owner's board (Dec 2, 2026)

Board art and pad table now follow the owner's photo (2 x 8: EN TXD RXD IO19 IO20 IO0 GND 3V3 / IO41 IO40 IO39 IO38 IO47 IO14 GND 5V; camera pins internal).
`project-s3cam-header.vlx` wires 4 LEDs (330 ohm) to IO14, IO41, IO47, IO38 and GND; run `FIXTURE=esp32s3-pin-fixtures/out/pin_matrix_esp32s3octal.flash.bin PROJECT=test/browser-e2e/project-s3cam-header.vlx RE=PV_ node runFx.mjs`
(prebuilt IDF v5.5.4 image; PV_ markers appear in the serial panel, shots/110, shots/111 is the board closeup from `s3camBoardShot.mjs`).

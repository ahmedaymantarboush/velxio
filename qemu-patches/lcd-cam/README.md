# ESP32-S3 LCD_CAM camera model (QEMU patch series)

Base: `qemu-source-31ac3334` (velxio.dev license download, sha256
3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56), **plus**
`qemu-patches/i2s-device/0001` (branch `feat/qemu-i2s-device`), which adds the
GDMA streaming API (`esp_gdma_stream_*`) this device uses. Apply from the tree
root: `git apply 0001-*.patch 0002-*.patch`. Both apply cleanly on base+i2s 0001
and on the full I2S stack (i2s 0001, 0002 and the wiring patch); checked.

Finding: the S3 machine had no LCD_CAM model. The tree has `GDMA_LCDCAM = 5`,
`DR_REG_LCD_CAM_BASE` and `ETS_LCD_CAM_INTR_SOURCE` but no device, so the base
was unimplemented and `esp_camera_init()` timed out waiting for frames.

1. `0001` `hw/misc/esp32s3_lcd_cam.c` + header, listed in `CONFIG_XTENSA_ESP32S3`
   in `hw/misc/meson.build`. Device `esp32s3.lcd_cam`, link property `gdma`.
2. `0002` wires it into `esp32s3-picsimlab` (0x60041000, irq source 24, GDMA) and
   makes `velxio_push_camera_frame()` (hw/misc/velxio_camera_export.c) deliver to
   it when registered, so the Python worker needs no change. The ESP32-CAM path
   (I2S0 camera) is untouched and still wins when its device is registered.

`src/` mirrors the final file contents.

## What it does
- Registers: CAM_CTRL, CAM_CTRL1, CAM_RGB_YUV, LC_DMA_INT_ENA/RAW/ST/CLR, LC_DATE;
  bit positions from ESP-IDF `lcd_cam_struct.h`. UPDATE / RESET / AFIFO_RESET
  strobes self-clear. Other registers read back.
- XCLK check: CLK_SEL != 0 and the divided clock in 6..24 MHz, else no VSYNC and
  no data (the sketch sees the usual frame timeout).
- VSYNC every 1/30 s virtual time while CAM_START is set (CAM_VSYNC irq).
- When the guest has started its GDMA IN link (PERI_SEL 5): the latest pushed
  frame streams in `cam_rec_data_bytelen+1` byte chunks, one per ms virtual,
  each ending in IN_SUC_EOF/IN_DONE. `cam_vs_eof_en=1`: one EOF at the real
  frame end. A short last chunk is delivered at its real length (no padding, no EOF on a short tail unless the frame ends there).
  A STOP of the link or a camera reset drops the frame in flight.
- `cam_byte_order` swaps byte pairs in 2-byte mode.

## Not done
- Item 5 of the spec (format coupling to the SCCB twin): frames are delivered as
  pushed, the host path is JPEG only, the converter registers are stored only.
- LCD half, HS/line interrupts, sync polarity bits, DVP pins.
- Not compiled against real QEMU headers yet (no build recipe at the time of
  writing); checked with gcc -fsyntax-only against stub headers and
  `git apply` on the source tree. Build and run the esp32-camera sketch test
  (spec item 7) once the recipe lands.
- `velxio_camera_export.c` is in the XTENSA_ESP32 meson list and now references
  the S3 device: a build that enables ESP32 without ESP32S3 would not link.
  The shipped libqemu-xtensa enables both.

## Update 0003: frame start delay (real esp32-camera driver)
- The driver restarts the GDMA link and resets the LCD_CAM on every VSYNC.
  Frame data now starts `FRAME_START_DELAY_NS` (4 ms) after VSYNC, so the
  guest ISR can stop/reset/restart first. `armed` is no longer consumed or
  cleared while the camera is stopped; the next VSYNC starts the frame.
- Verified with fixture `cam_ov2640_i2c0` (feat/i2s-fixtures) on the
  fixtures harness `run_qemu_ctypes.py`, no QEMU-side OV2640 (SCCB answered by
  the harness through picsimlab_i2c_event): 116 frames, all 320x240 JPEG,
  no NO-EOI / timeout.

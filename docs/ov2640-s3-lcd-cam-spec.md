# OV2640 on ESP32-S3: what the DVP port needs in QEMU

Status: spec for scheduling. Nothing here is built. Written for the standalone
OV2640 part (branch `feat/ov2640`).

## What works today on ESP32-S3

The SCCB control port. The part answers on the I2C bus fabric at 0x30 and, on a
QEMU board, the worker twin (`backend/app/services/esp32_ov2640.py`) answers the
guest. A driver can probe the sensor, read PID/VER/MID, select banks and soft
reset it. This needs nothing from QEMU beyond the I2C bridge that already exists.

## What does not work, and why

Pixel data. The ESP32-S3 has no I2S camera mode. Its camera interface is the
LCD_CAM peripheral (camera side), fed by GDMA. Velxio's QEMU patch set adds
a camera sink only for the plain ESP32 machine:

- `hw/misc/esp32_i2s_cam.c` (I2S0 camera mode) and `hw/i2c/esp32_ov2640.c`
- `hw/misc/velxio_camera_export.c`, exporting `velxio_push_camera_frame`

(names from `docs/BUILD-QEMU.md`; the sources are not in this repository and
`prebuilt/qemu` is empty in this checkout, so the claim that the S3 machine has
no LCD_CAM model rests on: no `lcd_cam` / `dvp` mention anywhere in backend,
docs, frontend or tests, and the upstream machine registering it as
unimplemented. Confirm against the QEMU tree before scheduling.)

Effect on a sketch: `esp_camera_init()` finds the sensor over SCCB and
configures it, then `cam_hal` waits for frames that never arrive (timeout,
"Failed to get the frame on time" style errors).

## Requirements for an LCD_CAM camera model

Sources read for this list: ESP32-S3 Technical Reference Manual v1.8, chapter 29
"LCD and Camera Controller (LCD_CAM)" (documentation.espressif.com/esp32-s3_technical_reference_manual_en.pdf;
the register bit semantics inside the chapter still need a read before coding),
esp-hal's `lcd_cam::cam` docs (DVP 8 or 16 bit, master or slave, DMA mandatory),
and esp32-camera `target/esp32s3/ll_cam.c` (raw.githubusercontent.com/espressif/esp32-camera/master/target/esp32s3/ll_cam.c),
which is the driver the sketches run. The registers below are the ones that
driver touches, so they are the minimum a model must accept.

1. LCD_CAM camera register block on the S3 machine:
   - `cam_ctrl`: `cam_clk_sel`, `cam_clkm_div_num/a/b` (camera clock divider),
     `cam_vsync_filter_thres`, `cam_vs_eof_en`, `cam_stop_en`,
     `cam_line_int_en`, `cam_byte_order`, `cam_bit_order`, `cam_update`.
   - `cam_ctrl1`: `cam_start`, `cam_reset`, `cam_afifo_reset`,
     `cam_rec_data_bytelen`, `cam_2byte_en` (8 vs 16 bit bus),
     `cam_vsync_filter_en`, `cam_vsync_inv`, `cam_hsync_inv`, `cam_de_inv`,
     `cam_clk_inv`, `cam_vh_de_mode_en`, `cam_line_int_num`.
   - `cam_rgb_yuv`: the converter (`cam_conv_bypass`, `cam_conv_mode_8bits_on`,
     `cam_conv_*_mode`), needed when the sketch asks for RGB565 or YUV output
     converted on chip.
2. Interrupts: `lc_dma_int_ena/st/clr` with `cam_vsync_int` (the driver's
   frame-start event) routed through the interrupt matrix.
3. GDMA IN link: the camera is a GDMA peripheral. The driver reads
   `GDMA.channel[n].in.int_st` and waits for `in_suc_eof`. The model must walk
   the descriptor chain the driver set up (as `esp32_i2s_cam.c` does for I2S0),
   write the stream, clear descriptor ownership, and raise `in_done` and
   `in_suc_eof`. With `cam_vs_eof_en = 0` the end of a frame comes from
   `cam_rec_data_bytelen`, not from VSYNC, so the byte count must follow the
   register.
4. Frame source: reuse the symbol the worker already calls,
   `velxio_push_camera_frame(buf, len)`, so no host-side change is needed. In
   JPEG mode deliver the JPEG bytes and end with an EOI the driver can find.
   The 23000-byte host bound (`OV2640_MAX_FRAME_BYTES`) was chosen for the
   32 KiB ESP32 walker; the S3 driver allocates a smaller JPEG frame buffer
   (`useWebcamFrames` notes width*height/5), so the bound may need to be
   tighter for S3.
5. Sensor-side coupling: read the SCCB registers the guest programmed (output
   format IMAGE_MODE 0xDA, size ZMOW/ZMOH/ZMHH) from the worker twin, so an
   RGB565 or YUV422 request gets raw frames and not a JPEG. Today the host path
   only carries JPEG.
6. Camera clock: the S3 supplies XCLK in master mode (esp-hal documents
   `with_master_clock`; the driver sets `cam_clk_sel` and the divider). The
   OV2640 needs 6 to 24 MHz (datasheet fOSC). A realistic model reports no
   frames when no XCLK is produced.
7. Test: a compiled `esp32-camera` sketch on ESP32-S3 that grabs one frame and
   prints its length and the JPEG SOI/EOI bytes, run against the rebuilt
   library and skipped when the library is absent (pattern:
   `test/backend/integration/test_esp32_gpio25_no_phantom_vsync.py`).

## Order of work

SCCB twin (done) -> LCD_CAM register block and interrupts -> GDMA in-link ->
frame push -> format coupling (item 5) -> clock check (item 6).

## Part-side changes when the model exists

None in the SCCB model. `Ov2640Camera.ts` already targets any bridge exposing
`sendCameraAttach / sendCameraFrame / sendCameraDetach`; the S3 bridge shares
`Esp32Bridge`. The catalog description and the part's header note should then
drop the "S3 frames not emulated" sentence.

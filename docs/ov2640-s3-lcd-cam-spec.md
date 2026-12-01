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

Verify every register name and bit against the ESP32-S3 Technical Reference
Manual, LCD_CAM chapter, before coding; the list is the shape of the work.

1. LCD_CAM register block on the S3 machine, camera half: control registers
   for camera mode, bus width (8 or 16 bit), VSYNC / HREF (H_ENABLE) polarity
   and filtering, frame/line size in bytes, `cam_start`, `cam_reset`, and
   `cam_clk` divider. The firmware (esp32-camera `ll_cam.c` for S3) writes
   these.
2. Interrupts: the camera VSYNC and "frame done" style interrupts the driver
   enables, routed to the interrupt matrix.
3. GDMA link: the camera is a GDMA peripheral (IN direction). The model needs
   a way to write received bytes into the descriptor chain the driver set up
   (the same descriptor walk `esp32_i2s_cam.c` does for I2S0), raising the
   GDMA in-done and in-suc-eof events. Descriptor ownership and EOF handling
   must match the driver's expectations or `cam_hal` drops frames.
4. Frame source: expose the same `velxio_push_camera_frame(buf, len)` symbol
   the worker already calls, so no host-side change is needed. JPEG mode:
   deliver the JPEG bytes as the DVP stream and end with an EOI the driver can
   find; the 23000-byte host bound (`OV2640_MAX_FRAME_BYTES`, same as the
   ESP32-CAM path) was chosen for the 32 KiB ESP32 walker; the S3 driver
   allocates a smaller JPEG frame buffer, so the bound may need to be tighter
   (`useWebcamFrames` already notes width*height/5 for the S3 build).
5. Sensor-side coupling: the model should read the SCCB registers the guest
   programmed (output format via IMAGE_MODE 0xDA, size via ZMOW/ZMOH/ZMHH) from
   the worker twin or the QEMU-side OV2640, so a RGB565 or YUV422 request gets
   raw frames, not a JPEG. Today the host path only carries JPEG.
6. Clock: the XCLK the S3 outputs (LEDC or LCD_CAM clock out) is not checked
   by the model today; the OV2640 needs 6 to 24 MHz (datasheet fOSC). A
   realistic model could report "no XCLK" as no frames.
7. Test: a compiled `esp32-camera` sketch on ESP32-S3 that reads one frame and
   prints its size and the JPEG SOI/EOI bytes, run against the rebuilt library
   (skip when the library is absent, like `test_esp32_gpio25_no_phantom_vsync`).

## Order of work

SCCB twin (done) -> LCD_CAM register block and interrupts -> GDMA in-link ->
frame push -> format coupling (item 5) -> clock check (item 6).

## Part-side changes

None in the SCCB model. `Ov2640Camera.ts` targets any bridge exposing
`sendCameraAttach / sendCameraFrame / sendCameraDetach`; the S3 bridge shares
`Esp32Bridge`.

With the LCD_CAM model wired in, the part's own CAM / FILE buttons
(`simulation/camera/hostCamera.ts`) feed it: the machine's webcam, or a still
image the user picked, encoded as JPEG at the size the guest programmed into
ZMOW/ZMOH/ZMHH and kept under `OV2640_MAX_FRAME_BYTES` (23000, the walker's
budget). The host path still carries JPEG only, so item 5 (format coupling)
stays open: a guest configured for RGB565 or YUV422 receives JPEG bytes.

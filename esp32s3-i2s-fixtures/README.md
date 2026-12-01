# ESP32-S3 I2S firmware fixtures (ESP-IDF v5.3.6, `i2s_std` driver)

Real compiled firmware for testing I2S emulation (Velxio / QEMU xtensa-esp32s3).
Toolchain: xtensa-esp-elf gcc 13.2.0 (esp-13.2.0_20250707), ESP-IDF v5.3.6, target esp32s3.

## Projects

| Project | What it does |
|---|---|
| `i2s_tx_sine` | I2S0 master TX, Philips format, **stereo** sine (L = 440 Hz, R = 880 Hz) to a MAX98357A. Variants: 16, 24 (24-bit in a 32-bit slot, MSB-aligned) and 32-bit. 16 kHz sample rate. |
| `i2s_rx_mic` | I2S1 master RX, Philips, **24-bit-in-32** slot, left slot only, from an INMP441. Prints samples on UART0. 16 kHz. |

## Wiring (default GPIOs, change in menuconfig: `I2S TX fixture` / `I2S RX fixture`)

TX, ESP32-S3 to MAX98357A:

| ESP32-S3 | MAX98357A |
|---|---|
| GPIO5 (BCLK) | BCLK |
| GPIO6 (WS / LRCLK) | LRC |
| GPIO7 (DOUT) | DIN |
| 5V / GND | VIN / GND |

RX, INMP441 to ESP32-S3:

| INMP441 | ESP32-S3 |
|---|---|
| SCK | GPIO15 (BCLK, driven by ESP32) |
| WS | GPIO16 (driven by ESP32) |
| SD | GPIO17 (data in) |
| L/R | GND (data on left slot) |
| VDD / GND | 3V3 / GND |

## UART output (115200 on UART0)

- TX: `I2S_TX_START bits=<16|24|32> rate=16000 bclk=5 ws=6 dout=7`, then once per second `I2S_TX_OK bytes_written=<n> first_L=<v> first_R=<v>`.
- RX: `I2S_RX_START rate=16000 sck=15 ws=16 sd=17`, then per block `I2S_RX blk=<n> n=<count> raw0=0x<32-bit raw word> s24: <8 signed 24-bit samples>` (24-bit value = raw >> 8).

## Outputs (`out/`)

For each of `tx_sine_16`, `tx_sine_24`, `tx_sine_32`, `rx_mic`:
- `<name>.elf`: firmware ELF
- `<name>.app.bin`: app image only
- `<name>.flash.bin`: merged flash image padded with 0xFF to exactly 4 MB (bootloader + partition table + app; QEMU only accepts 2/4/8/16 MB images) loadable at offset 0, e.g. `qemu-system-xtensa -machine esp32s3 -drive file=<name>.flash.bin,if=mtd,format=raw -nographic`
- `logs/<name>.compile.log`: full compile log

## Rebuild

```
. $IDF_PATH/export.sh
./build.sh
```

## Camera fixture: `cam_ov2640`

esp32-camera (component `espressif/esp32-camera ^2.0.0`, fetched by the IDF component manager), S3 LCD_CAM interface, OV2640, JPEG, QVGA 320x240. PSRAM off, frame buffer in internal DRAM (QEMU models no octal PSRAM).
Pins: XCLK 15, SIOD 4, SIOC 5, D0..D7 = 11, 9, 8, 10, 12, 18, 17, 16, VSYNC 6, HREF 7, PCLK 13.
UART: `CAM_START ...`, `CAM_INIT_OK pid=0x2642`, then every 0.5 s `CAM_FRAME n=<i> 320x240 len=<bytes> jpeg_soi=ffd8 crc=<hex>` (crc32 of the whole frame). Failure prints `CAM_INIT_FAIL` / `CAM_FRAME_FAIL`.
Result on libqemu combined `libqemu-xtensa-s3i2c-lcdcam-4b742019.so` (sha256 70240ca4..., i2s + lcd-cam cb05fde + S3 I2C0/I2C1) with the 5731-byte JPEG (host crc32 `d5a764c2`), 40 s window: `CAM_INIT_OK pid=0x0026`, 79 frames, every one `len=5731 jpeg_soi=ffd8 crc=d5a764c2`, 0 failures. This is esp32-camera's default SCCB on I2C port 1, so the I2C1 model is what makes it work.
Output: `out/cam_ov2640.{elf,app.bin,flash.bin}`, log `logs/cam_ov2640.compile.log`. Build manually: `cd cam_ov2640 && idf.py set-target esp32s3 && idf.py build`.
Note: cam_ov2640.flash.bin is also padded to 4MB (esptool merge_bin --fill-flash-size 4MB).

## Raw LCD_CAM fixture: `cam_lcdcam_raw`

No SCCB, no sensor probe, no esp32-camera. Programs the S3 LCD_CAM DVP receiver and a GDMA RX channel (peripheral 5) exactly as esp32-camera's `ll_cam.c` does (clk_sel 3, 20 MHz XCLK divider, 2048-byte EOF chunks, 16 descriptors), then polls `in_suc_eof` and reports each frame. Independent of I2C.
UART: `CAMLC_START`, `CAMLC_GDMA channel=0`, `CAMLC_CFG cam_ctrl=.. cam_ctrl1=..`, then per frame `CAMLC_FRAME n=<i> chunks=<k> soi=ffd8 eoi_offset=<byte> first8=<hex>`; `CAMLC_NO_FRAME` if nothing arrives in 3 s.
Output: `out/cam_lcdcam_raw.{elf,app.bin,flash.bin}`, log `logs/cam_lcdcam_raw.compile.log`.
Test result with libqemu a33cab3e and a pushed 5731-byte 320x240 JPEG: frames arrive, `chunks=3 soi=ffd8 eoi_offset=5729` (matches the file's FF D9 at offset 5729).

## I2C master fixture: `i2c_master_probe`

New `i2c_master` driver. Port, pins, speed in menuconfig `I2C master fixture` (defaults port 0, SDA 8, SCL 9, 100 kHz). Two builds: `i2c_master_probe_port0` and `i2c_master_probe_port1` (esp32-camera's SCCB uses port 1).
Loop every 3 s, one line per step:
- `I2CF_PROBE addr=0x30|0x3c|0x24|0x50 ack=0|1 err=..` (`i2c_master_probe`)
- OV2640-style SCCB at 0x30: `I2CF_SCCB_WRITE reg=0xff val=0x01`, `I2CF_SCCB_READ PIDH/PIDL` (expect 0x26/0x42 on an OV2640 slave), write 0x12=0x40 then `I2CF_SCCB_READ COM7`, and a combined `I2CF_SCCB_TXRX` read of reg 0x0a
- `I2CF_SH1106 cmd AE=.. AF=..` (control byte 0x00 + 0xAE / 0xAF to 0x3C)
- `I2CF_PN532 tx=.. rx=.. bytes=..` (GetFirmwareVersion frame to 0x24, 8-byte read back)
Outputs `out/i2c_master_probe_port{0,1}.{elf,app.bin,flash.bin}`, logs `logs/i2c_master_probe_port{0,1}.compile.log`.
Result on the combined .so (I2C0 + I2C1): both ports identical. `I2CF_PROBE addr=0x30 ack=1`, 0x3c/0x24/0x50 `ack=0 err=ESP_ERR_NOT_FOUND`; SCCB write 0xff=0x01 OK; `I2CF_SCCB_READ PIDH val=0x26`, `PIDL val=0x42`; COM7 write/read 0x40; `I2CF_SCCB_TXRX reg=0x0a val=0x26`. Then `I2CF_SH1106 cmd AE=ESP_ERR_INVALID_STATE AF=ESP_ERR_INVALID_STATE` and `I2CF_PN532 tx=... rx=ESP_ERR_INVALID_STATE`, and the guest panics: `Guru Meditation Error: Core 0 panic'ed (StoreProhibited)`, EXCVADDR 0x00000000, PC 0x403782b0. That is the IDF `i2c_master` receive path after an address NACK (stale `contains_read`), not the model: the fixture does a receive from a NACKed address (0x3C / 0x24). Every line before it succeeds on both ports.

## `cam_ov2640_i2c0`

Variant of `cam_ov2640` with SCCB on I2C port 0 (legacy driver installed by the app, SDA 4 / SCL 5, `pin_sccb_sda = -1`, `sccb_i2c_port = 0`) because the QEMU S3 machine models only I2C0. No PSRAM, frame buffer in DRAM, 4MB-padded image. Output `out/cam_ov2640_i2c0.{elf,app.bin,flash.bin}`, log `logs/cam_ov2640_i2c0.compile.log`. UART lines as `cam_ov2640` (`CAM_INIT_OK`, `CAM_FRAME ...`, `CAM_FRAME_FAIL`).
`CAM_FRAME` also prints a CRC32 of the whole frame (`crc=<hex>`), so the delivered bytes can be compared with the pushed JPEG.
Result on libqemu lcdcam-v2 (`libqemu-xtensa-amd64-lcdcam-v2-1972baf1.so`, sha256 6529c317..., device commit cb05fde) with the 5731-byte 320x240 JPEG (host crc32 `d5a764c2`): `CAM_INIT_OK pid=0x0026`, then 28 frames in 15 s, `len=5731 jpeg_soi=ffd8 crc=d5a764c2` on every one, 0 failures. Frame bytes are identical to the pushed JPEG.
On the earlier build (`9bf0ef99`) this same image printed `cam_hal: NO-EOI - JPEG end marker missing` and `CAM_FRAME_FAIL`; see `cam_ov2640_i2c0_dbg` below for the mechanism.

## Instrumented camera fixture: `cam_ov2640_i2c0_dbg`

Same as `cam_ov2640_i2c0` (esp32-camera on I2C port 0, no PSRAM, DRAM fb) with a locally patched copy of esp32-camera in `cam_ov2640_i2c0_dbg/components/esp32-camera` (component manager fetch replaced by the patched tree). Two `printf`s added:
- in `driver/cam_hal.c` `cam_task` (ISR/event loop), one line per event: `CAMDBG ev#<n> <EOF|VSYNC> state=<s> cnt=<c> frame_pos=<p> fblen=<bytes> half=<bytes> slot=<i> hb[0..3]=<hex> hb[last4]=<hex>`
- in `cam_take` just before the EOI search: `CAMDBG take: fblen=<bytes> buf[0..3]=<hex>`

Output `out/cam_ov2640_i2c0_dbg.{elf,app.bin,flash.bin}`, log `logs/cam_ov2640_i2c0_dbg.compile.log`.

Observed on libqemu `a33cab3e` with the pushed 5731-byte JPEG (one run, 15 s): 343 VSYNC events, 6 EOF events, 6 takes, each take `fblen=2048 buf[0..3]=ffd8ffe0` then `cam_hal: NO-EOI - JPEG end marker missing`. Per frame: many `VSYNC state=1 cnt=0 fblen=0` events while the armed half-buffer already holds chunk 0 (`hb[0..3]=ffd8ffe0 hb[last4]=febde71f`), then exactly one `EOF state=1 cnt=0 fblen=0`, then one `VSYNC cnt=1 fblen=1024` whose half-buffer is all zeroes. So the driver advances the frame by one half-buffer per EOF and ends it on the next VSYNC: the frame stops at 2048 bytes (SOI + one zero chunk) and never reaches the FF D9 at byte 5729.
Same run on lcdcam-v2 (cb05fde): 428 events, 300 VSYNC / 128 EOF, 28 takes, 28 frames, 0 failures. One frame, verbatim:
```
ev#20 EOF   state=1 cnt=0 frame_pos=0 fblen=0    slot=0 hb[0..3]=ffd8ffe0 hb[last4]=febde71f
ev#21 EOF   state=1 cnt=1 frame_pos=0 fblen=1024 slot=1 hb[0..3]=f427abff hb[last4]=a47bf947
ev#22 EOF   state=1 cnt=2 frame_pos=0 fblen=2048 slot=2 hb[0..3]=fbae27fc hb[last4]=e2bff91a
ev#23 EOF   state=1 cnt=3 frame_pos=0 fblen=3072 slot=3 hb[0..3]=758ffafc hb[last4]=7dff00db
ev#24 EOF   state=1 cnt=4 frame_pos=0 fblen=4096 slot=4 hb[0..3]=a91efe51 hb[last4]=30fed0cb
ev#25 VSYNC state=1 cnt=5 frame_pos=0 fblen=5120 slot=5 hb[0..3]=ff00e7c1 hb[last4]=00000000
CAMDBG take: fblen=6144 buf[0..3]=ffd8ffe0
```
So now the driver gets 5 EOFs (one per full 1024-byte chunk, `cnt` 0..4), then the VSYNC that ends the frame copies the sixth, short chunk (611 real bytes, rest zeroes) and `cam_take` trims 6144 to 5731 by finding FF D9 at byte 5729. The 4 ms frame-start delay after VSYNC in cb05fde is what lets the driver's VSYNC restart finish before data arrives.

## LCD_CAM descriptor dump fixture: `cam_lcdcam_dump`

No SCCB, no sensor, no esp32-camera driver. Same raw receiver setup as `cam_lcdcam_raw` (clk_sel 3, 20 MHz, GDMA RX peripheral 5, `cam_rec_data_bytelen = CHUNK-1`), but it builds 16 DMA nodes of `CHUNK` bytes, starts the receiver, runs 120 ms, stops it, and dumps what the DMA left:
- `CAMDUMP_REGS in.int_raw=.. lc_dma_int_raw=.. suc_eof_des_addr=.. desc0=.. in.state=.. in.link.addr=..`
- per node: `CAMDUMP_NODE <i> len=.. size=.. suc_eof=.. owner=.. first4=.. last4=.. soi=<0|1> first_ffd9=<offset|-1>`

Kconfig `LCD_CAM dump fixture`: `DUMP_CHUNK` (default 1024) and `DUMP_RING` (circular ring instead of a linear chain; linear chain leaves the last node's `next` NULL). Two builds: `out/cam_lcdcam_dump_ring{0,1}.{elf,app.bin,flash.bin}`, logs `logs/cam_lcdcam_dump_ring{0,1}.compile.log`.

Observed on libqemu `a33cab3e` (5731-byte JPEG, 18 s, 11 dump rounds, identical every round):
- ring=0: all 16 nodes `len=1024 suc_eof=1 owner=0`, DMA halted (`in.link.addr` unchanged, `in.int_raw=0x3`, `suc_eof_des_addr` = last node). Node 0 `first4=ffd8ffe0 last4=febde71f`; node 5 `first_ffd9=609` (EOI at byte 5*1024+609 = 5729); nodes 6..11 repeat the same frame; 12..15 the start of a third.
- ring=1: ring wrapped, node 0 holds mid-frame bytes and nodes 6..11 hold one whole frame from SOI to `first_ffd9=609`; the ring keeps streaming across rounds (`suc_eof_des_addr` = descriptor 1).
So every descriptor the DMA filled carries `suc_eof=1` and `len=1024`: per-chunk EOF is set on the DMA side and the byte stream is framed correctly (SOI at chunk 0, FF D9 inside chunk 5).


## `i2c_sh1106` and `i2c_pn532_ntag` (new i2c_master driver, port via `CONFIG_I2CF_PORT`)

- `i2c_sh1106`: SH1106 at 0x3C, 22-command init, 8 pages of the pattern `byte = col ^ (page*0x11)` (column window starts at 2), display on, then invert/normal loop. UART: `SH1106_START/PROBE/INIT/DRAW/ALIVE`, `SH1106_CMD_FAIL`/`SH1106_DATA_FAIL` on errors.
- `i2c_pn532_ntag`: minimal PN532 driver (I2C 0x24): GetFirmwareVersion, SAMConfiguration, InListPassiveTarget, NTAG215 GET_VERSION / READ page 4 / WRITE page 5 (DEADBEEF) / readback, InRelease. UART: `PN532_FW/SAM/TAG/NTAG_VERSION/READ/WRITE/READBACK`.
- Outputs: `out/{sh1106,pn532_ntag}{,_port1}.{elf,app.bin,flash.bin}`; build with `./build2.sh <name> <dir> [sdkconfig line]`.
- Harness `harness/run_i2c_parts.py FLASH SECS sh1106|pn532` (env `SLAVES_PY` = backend esp32_i2c_slaves.py) drives the project's I2CWriteSink / Pn532Slave from the picsimlab I2C callback. Logs: `logs/run_*.log`.

## cam_ov3660

ESP32-S3-CAM (N16R8) fixture with an OV3660 on SCCB 0x3C (16-bit register
addresses, chip ID 0x3660 at 0x300A/0x300B). Initialises the esp32-camera
driver in JPEG/QVGA and logs `CAM_INIT_OK` and per-frame `CAM_FRAME` lines.
Run on the patched QEMU with `harness/run_cam_ov3660.py <flash.bin> <seconds>`.
The model is derived from the esp32-camera driver (the datasheet is NDA).

cam_ov3660 options (Kconfig): formats JPEG/RGB565/YUV422, sizes QVGA/VGA/SVGA/UXGA/QXGA,
`CAM_FB_PSRAM` puts the frame buffer in PSRAM. UXGA and QXGA need it, with
`CONFIG_SPIRAM=y`, `CONFIG_SPIRAM_MODE_OCT=y` and QEMU run with
`CAM_PSRAM_MB=8 python3 harness/run_cam_ov3660.py <flash.bin> <secs> <frame file>`.
Raw formats need a raw frame file as the third argument (JPEG is the default).

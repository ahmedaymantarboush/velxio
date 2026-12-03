# ESP32-S3 I2C master model (QEMU patch series)

Base: `qemu-source-31ac3334` (velxio.dev license download, sha256
3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56). The single
patch applies with `git apply 0001-*.patch` (or `patch -p1`) from the tree root;
checked against a clean extract of that archive. It is independent of the I2S and
LCD_CAM series: it touches `hw/xtensa/esp32s3.c`, `hw/misc/meson.build` and
`hw/i2c/picsimlab_i2c.c` only, and adds two new files.

## What was wrong

The `esp32s3-picsimlab` machine mapped one `esp32.i2c` device with the ESP32-C3
register map at 0x60013000 and stopped there:

- no I2C1 at 0x60027000 (interrupt source `ETS_I2C_EXT1_INTR_SOURCE`), which is
  the port esp-camera's SCCB uses by default;
- on a NACKed write the C3 code path left the transfer half-finished and could
  raise trans-complete/RX activity anyway. With the new `i2c_master` driver
  (`components/esp_driver_i2c/i2c_master.c`) that shows up as a panic:
  StoreProhibited inside `i2c_ll_read_rxfifo`, called from
  `i2c_isr_receive_handler` (the ISR's receive path runs whenever
  `contains_read` is set and TRANS_COMPLETE/END_DETECT arrives, so a stale
  operation pointer gets written through), plus `ESP_ERR_INVALID_STATE` from
  `s_i2c_synchronous_transaction`.

## What the patch adds

`hw/misc/esp32s3_i2c.c` + `include/hw/misc/esp32s3_i2c.h`, device
`esp32s3.i2c`, property `port` (0/1, the host bus number). Full ESP32-S3
register map from ESP-IDF `soc/esp32s3/register/soc/i2c_reg.h`,
`include/soc/i2c_struct.h` and `hal/esp32s3/include/hal/i2c_ll.h`:

| Area | Modelled |
|---|---|
| Registers | SCL_LOW/HIGH_PERIOD, CTR (MS_MODE, TRANS_START, FSM_RST, UPGATE, TX/RX_LSB_FIRST), SR (RESP_REC, BUS_BUSY, RX/TX FIFO counts), TO, SLAVE_ADDR, FIFO_ST, FIFO_CONF (FIFO resets, NONFIFO_EN logged as unimplemented), SDA_HOLD/SAMPLE, SCL start/rstart/stop hold+setup, FILTER_CFG, CLK_CONF, SCL_ST/MAIN_ST timeouts, SCL_SP_CONF, SCL_STRETCH_CONF, DATE |
| FIFOs | 32 bytes each, at DATA (0x1c) and the 0x100 (TX) / 0x180 (RX) windows |
| Commands | COMD0..7, BYTE_NUM, ACK_CHECK_EN, ACK_EXP, ACK_VAL, OP_CODE (RSTART 6, WRITE 1, READ 3, STOP 2, END 4), DONE bit 31 set per executed command |
| Interrupts | RAW/CLR/ENA/STATUS for the full 18-bit set (RXFIFO_WM, TXFIFO_WM, RXFIFO_OVF, END_DETECT, BYTE_TRANS_DONE, ARBITRATION_LOST, MST_TXFIFO_UDF, TRANS_COMPLETE, TIME_OUT, TRANS_START, NACK, TXFIFO_OVF, RXFIFO_UDF, SCL_ST_TO, SCL_MAIN_ST_TO, DET_START, SLAVE_STRETCH, GENERAL_CALL) |

Command-sequence rules the driver relies on:

- a WRITE whose first byte is the address byte starts the bus transfer; with
  ACK_CHECK_EN a NACK sets NACK + SR.RESP_REC, releases the bus and drops the
  remaining commands, and raises no TRANS_COMPLETE (the driver then issues its
  own STOP and waits for BUS_BUSY to clear, which it does);
- STOP ends the transfer: TRANS_COMPLETE, BUS_BUSY cleared;
- END raises END_DETECT and leaves the bus busy;
- READ bytes are in the RX FIFO before the completion interrupt is raised, so
  the driver's receive ISR never pops an empty FIFO.

Machine wiring: two instances, 0x60013000 with `ETS_I2C_EXT0_INTR_SOURCE` and
0x60027000 with `ETS_I2C_EXT1_INTR_SOURCE`, each with the `picsimlab_i2c` host
slave on its bus. `picsimlab_i2c` gained a `bus-id` property (default -1 keeps
the old creation-order counter) so `picsimlab_i2c_event` always receives the
controller's port number as its `bus` argument. Event encoding is unchanged:
START_SEND 1, FINISH 3, WRITE 5 (data in bits 15:8), START_RECV 0, READ 6, ACK
= return 0, NACK = return 1 on START or WRITE.

Pin routing: the guest programs the GPIO matrix (I2CEXT0/1 SDA/SCL in/out
signals) and IO_MUX as usual; the model does not drive SDA/SCL at pin level, the
host devices are reached through the bus callback, as on the ESP32/C3 machines.
SCL timing registers are stored but do not gate transfers (they run to
completion in one MMIO write).

## Build

`qemu-build/debs-route/build-libqemu-xtensa-noroot.sh` with
`PATCHES="qemu-patches/s3-i2c/0001-*.patch"`, then relink and strip. Measured on
1 vCPU / 2 GB: configure 30 s, ninja 1567 steps 269 s, relink + strip 2 s.

Stripped library from this series:
`libqemu-xtensa.so.stripped`, 18,946,888 bytes, sha256
`9486464f1e3e6db3784df410a4d15c2098ba275b5124d1b3b06cc9286d73c38c`.

## Acceptance

`esp32s3-i2s-fixtures/out/i2c_master_probe_port0.flash.bin` and
`..._port1.flash.bin` (ESP-IDF v5.3.6, new `i2c_master` driver), run through
`harness/run_i2c.py` (ctypes harness; slaves: OV2640 SCCB at 0x30, SH1106 at
0x3c, PN532 at 0x24, every other address NACKs). Raw output in `logs/`.

Both ports, repeatedly over 10 s of run time, no panic, no guru meditation:

- probe 0x30 / 0x3c / 0x24: ack=1, err=ESP_OK;
- probe 0x50 (nobody home): ack=0, err=ESP_ERR_NOT_FOUND;
- OV2640 SCCB: bank write accepted, PIDH reads 0x26, PIDL reads 0x42, COM7
  write 0x40 reads back 0x40, combined transmit+receive of reg 0x0a returns 0x26;
- SH1106 at 0x3c: both 0x00+0xAE and 0x00+0xAF writes return ESP_OK;
- PN532 at 0x24: 9-byte frame transmitted, 8 bytes received (ACK frame).

The event log shows `bus=0` for the port-0 image and `bus=1` for the port-1
image, with the START_SEND/WRITE/START_RECV/READ/FINISH sequence per transaction.

## Combined build (all S3 series)

Not in the release build. `qemu-1.2.12-i2c1-r4` models I2C1 with
`0009-esp32s3-i2c1-controller.patch`, which adds a `bus-id` property to the
existing `picsimlab_i2c` device and instantiates a second controller in
`esp32s3-picsimlab` — no new device file, no series B. The series-B model below
is kept and still applies, opt-in: `QEMU_PATCH_SET=legacy scripts/build-qemu.sh`.
Both pass the port-1 camera test; see `qemu-patches/README.md`.

Applied in this order on `qemu-source-31ac3334`:
`i2s-device/0001` (GDMA streaming API), `i2s-device/0002` (I2S std-mode
controller), `0001-esp32s3-i2s-wiring`, `lcd-cam/0001`, `lcd-cam/0002`, then
`0001-hw-misc-add-ESP32-S3-I2C-master-model.patch` from this directory. All apply
with `patch -p1`; the only manual step is the I2C block in
`hw/xtensa/esp32s3.c`, whose context the wiring and lcd-cam patches move (both
hunks re-applied by hand).

Stripped `libqemu-xtensa.so`: 18,967,848 bytes, sha256
`5574f4366b1c21f0d59c03d10b6068dcb13fe5c9cb5e74f36ae61aaebd49a69c`.

Note on the LCD_CAM series (corrected 2026-12-03): the
`qemu-patches/lcd-cam/0001-*.patch` file is **no longer stale** with respect to
`qemu-patches/lcd-cam/src/`. It was regenerated after commit cb05fde ("delay
frame start after VSYNC, real-length tail chunk"): applying the patch file to a
fresh extract of `qemu-source-31ac3334` yields files identical to `src/`
(0 diff lines for both `esp32s3_lcd_cam.c` and its header), and the patched
device carries `FRAME_START_DELAY_NS 4000000` and the real-length tail chunk. A
build from the patch files alone therefore carries the frame fix. The numbers
below are from the earlier build made by copying `src/` over the tree; they
match a patch-file build.

Results on that exact library (ctypes harnesses, `esp32s3-picsimlab`):

- `i2c_master_probe_port0` / `_port1`: clean, as above (0x50 NACKs with
  `ESP_ERR_NOT_FOUND`, no panic; host events arrive on bus 0 and bus 1).
- `tx_sine_16`: `I2S_TX_START bits=16 rate=16000`, then `I2S_TX_OK` every second
  with sine samples (first_L 2506 / first_R -4973 on the first block).
- `rx_mic`: `I2S_RX_START`, then 64-sample blocks with the host sine
  (0 4484 8286 10826 11718 ...).
- `cam_lcdcam_raw`: frames arrive, `chunks=3 soi=ffd8 eoi_offset=5729`, matching
  the 5731-byte pushed JPEG.
- `cam_ov2640` (fixtures commit 05053bf, SCCB on I2C1): `CAM_INIT_OK pid=0x0026`
  then 136 frames in 40 s, each `320x240 len=5731 jpeg_soi=ffd8 crc=d5a764c2`,
  i.e. byte-identical to the pushed JPEG. No frame failures.

Conclusion: the earlier "no frames on the combined build" was the stale
LCD_CAM patch, not the I2C model - the same I2C model reaches the camera
through I2C1 (SCCB traffic on bus 1) and the frames land once cb05fde's device
code is in the tree.

# ctypes harness for libqemu-xtensa.so (esp32s3-picsimlab)

`run_qemu_ctypes.py FLASH.bin SECONDS` loads `./libqemu-xtensa.so` from the current dir, registers the picsimlab callback struct
(write_pin, dir_pin, i2c_event, spi_event, uart_tx, pinmap, rmt, gpio_matrix, spi_batch, + I2S tx_event / rx_pull tail),
boots the image (`-M esp32s3-picsimlab -nographic -L <cwd> -drive file=FLASH,if=mtd,format=raw`) and prints the UART (QEMU
stdout and the uart callback both reach stderr) plus an I2S analysis.

Needs in the cwd: `libqemu-xtensa.so`, `esp32s3_rev0_rom.bin` (from Espressif's qemu-xtensa tarball, `share/qemu/`).
Shared libs: libfdt.so.1 and libslirp.so.0 (Ubuntu jammy debs extracted, point LD_LIBRARY_PATH at them).

Camera: `JPEG=test_320x240.jpg python3 run_qemu_ctypes.py FLASH 30` pushes the JPEG once a second via
`velxio_push_camera_frame(buf, len)` wrapped in `bql_lock_impl(b'h', 0)` / `bql_unlock()` (not taking the BQL aborts QEMU).

The OV2640 SCCB slave is the `on_i2c` function (picsimlab_i2c_event): addr 0x30 only, ops in the low byte
0=START_RECV 1=START_SEND 3=FINISH 5=WRITE (data in bits 15:8) 6=READ (return the byte); return 0 = ACK, 1 on START to any
other address = NACK. Regs: bank select 0xFF (bit0), bank1 0x0A=0x26 0x0B=0x42 0x1C=0x7F 0x1D=0xA2 (PID/MID), everything else a plain write/read register file.
It also logs the first 60 I2C events to stderr as "I2C bus=.. addr=.. ev=..".
I2S: rx_pull answers a 1 kHz sine; tx_event samples are analysed (min/max/zero crossings) and dumped to dump.json.

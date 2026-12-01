# ESP32-S3 I2C master controller (QEMU patch)

Base: `qemu-source-31ac3334` (sha256 3e539ff1...43db56) + i2s-device 0001/0002 + i2s wiring + lcd-cam 0001/0002.
Apply from the tree root with `patch -p1 < 0001-esp32s3-i2c-master-controller.patch` (paths a/ b/).

Finding: the S3 machine already had one I2C controller, a reuse of the ESP32/C3 `esp32.i2c` model
(C3 map, I2C0 only, repeated start sent a STOP, no I2C1, no NACK semantics beyond a flag).
This replaces it with `hw/i2c/esp32s3_i2c.c` (`esp32s3.i2c`), two instances: I2C0 0x60013000 (source 42),
I2C1 0x60027000 (source 43), each with a `picsimlab_i2c` host slave (bus ids 0, 1).

Model: COMD0..7 (RSTART 6, WRITE 1, READ 3, STOP 2, END 4), 32-byte TX/RX FIFO behind DATA 0x1c,
NONFIFO RAM windows 0x100/0x180, INT raw/ena/st/clr (WM, OVF, END_DETECT, BYTE_TRANS, UDF, TRANS_COMPLETE,
TRANS_START, NACK), STATUS (BUS_BUSY, RESP_REC, FIFO counts), FIFO_ST, SCL timing -> transaction bus time on
the virtual clock, true repeated start, last-byte NACK, command pointer kept after NACK. Env `VELXIO_I2C_TRACE=1`
prints register traffic to stderr.
Not modelled: slave mode, arbitration, stretching, timeouts. Pin routing stays in the GPIO matrix model.

Tests (harness/run_fw.py with EARLY=1, sensor_attach ov2640 bus 0/1): fixture_i2c_probe (legacy driver, both
controllers: bank select, PID 0x26 0x42, write/readback, absent address NACK) passes.

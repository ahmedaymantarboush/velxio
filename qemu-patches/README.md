# qemu-patches

Patches against the Velxio QEMU source archive `qemu-source-31ac3334`
(sha256 3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56).
Apply from the tree root with `git apply qemu-patches/*.patch`.

- `0001-esp32s3-i2s-wiring.patch`: maps I2S0 (0x6000F000) and I2S1 (0x6002D000)
  in the `esp32s3-picsimlab` machine, binds them to GDMA (GDMA_I2S0/1) and the
  interrupt matrix, appends `picsimlab_i2s_tx_event` / `picsimlab_i2s_rx_pull`
  at the END of `callbacks_t` (field order is ABI), exports
  `qemu_picsimlab_i2s_abi()` as the worker's capability probe, The meson entry for
  `hw/misc/esp32s3_i2s.c` (S3 list) comes with the device patches in
  `i2s-device/` (branch feat/qemu-i2s-device). Apply this patch, then those.

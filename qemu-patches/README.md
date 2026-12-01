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

## Where the app looks for the patched library

Nothing in the app requires the patch. With a stock library the worker logs
`[i2s] libqemu has no qemu_picsimlab_i2s_abi; I2S host hooks disabled` and
every other board feature behaves exactly as before.

To hand ESP32-S3 I2S audio the patched build, put it somewhere and point one
of two variables at it:

| Variable | Value |
|---|---|
| `VELXIO_QEMU_I2S_LIB` | full path to `libqemu-xtensa.so` (`.dylib`, `.dll`) |
| `VELXIO_QEMU_I2S_PATH` | a directory holding it under that name |

Resolution order for the Xtensa library is `QEMU_ESP32_LIB`, then the two
variables above, then `VELXIO_QEMU_PATH`, then the file beside
`backend/app/services/`. An explicit `QEMU_ESP32_LIB` always wins, and the
RISC-V library (`libqemu-riscv32`) never picks up the I2S variables.

`GET /api/simulation/esp32/capabilities` answers what the running install
can do, without starting a board:

```json
{"libqemu_xtensa": "/app/lib/libqemu-xtensa.so",
 "i2s": {"available": true, "abi": 1, "lib": "...", "reason": ""}}
```

`reason` is `libqemu-missing` when no library is found and
`libqemu-without-i2s` when the one found is stock. The check reads the ELF
export table on Linux rather than loading the emulator into the API process;
`check_lib_i2s.py` does the same check by loading it, for a build you are
testing directly.

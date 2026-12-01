# ESP32-S3 I2S for libqemu-xtensa (standard mode, TX + RX over GDMA)

Lets ESP-IDF's `i2s_std` driver run on the `esp32s3-picsimlab` machine, so an
external I2S part works on any GPIO the sketch picks: an INMP441 mic on RX
(SCK/WS/SD) and a MAX98357A amp on TX (BCLK/WS/DIN). The pads are resolved
through the GPIO matrix like every other peripheral: the machine drives the
I2S signal ids, the sketch routes them, no pin is hard-coded.

## Patches

| Patch | What it does |
| --- | --- |
| `0001` | `esp_gdma`: streaming cursor API (`esp_gdma_stream_out/in`) for peripherals that move frames continuously, plus latching `OUT_SUC_EOF_DES_ADDR` on an EOF descriptor |
| `0002` | `hw/misc/esp32s3_i2s.c`: I2S0/I2S1 in standard (Philips) mode, 2 ms virtual-clock tick, rate decoded from the driver's own clock registers |
| `0003` | `hw/xtensa`: map `DR_REG_I2S_BASE` / `DR_REG_I2S1_BASE`, link to GDMA I2S0/I2S1, route the interrupt through the interrupt matrix, append the two host callbacks to `callbacks_t` |

Apply on a clean QEMU tree (the one `libqemu-xtensa-amd64 1.2.11` is built
from, source sha256 `3e539ff1…`):

```
git am 0001-*.patch 0002-*.patch 0003-*.patch
```

`src/` holds the resulting files for reading; the patches are what to apply.

## Host ABI

Appended at the end of `callbacks_t` in `hw/xtensa/esp32_picsimlab.c` (never
inserted in the middle: the worker binds by offset):

```c
void (*picsimlab_i2s_tx_event)(uint8_t port, uint8_t bits, uint8_t channels,
                               uint32_t rate, const int32_t *data, int nframes);
int  (*picsimlab_i2s_rx_pull)(uint8_t port, uint8_t bits, uint8_t channels,
                              uint32_t rate, int32_t *out, int nframes);
```

TX samples arrive left-justified in `int32_t`, `nframes` frames of
`channels` samples. RX returns however many frames the host has; a short pull
reads as silence (a floating SD line). Both callbacks are optional: with
neither attached (standalone `qemu-system-xtensa`) the model still consumes
and produces GDMA traffic, which is what keeps the guest's
`i2s_channel_write` from blocking.

## Verified

Booted standalone on the fixtures from `feat/i2s-fixtures` (`esp32s3-i2s-fixtures/out`),
each image padded to 4 MB (`truncate -s 4M`, the machine only accepts
2/4/8/16 MB flash images):

| Fixture | Result |
| --- | --- |
| `tx_sine_16` | `I2S_TX_START bits=16 rate=16000 bclk=5 ws=6 dout=7`, then 53 × `I2S_TX_OK` (stereo 440/880 Hz, 16-bit) |
| `tx_sine_24` | `I2S_TX_OK`, 24-bit in 32-bit slots |
| `tx_sine_32` | `I2S_TX_OK`, 32-bit slots |
| `rx_mic` | `I2S_RX_START rate=16000 sck=15 ws=16 sd=17`, 994 × `I2S_RX blk=…` |

Command:

```
./qemu-system-xtensa -M esp32s3-picsimlab -nographic \
  -drive file=tx_sine_16.4mb.bin,if=mtd,format=raw
```

Standalone RX reads zeros: there is no host mic without the worker. The
worker path (`esp32_worker.py` + the `.so`) is what supplies real samples.

## Three register details that cost a debugging session

- **`TX_CONF.TDM_EN` (bit 19) is set for plain `i2s_std` on the S3.** It is the
  two-slot framing, not a TDM mode. Treating it as "unmodelled mode" leaves the
  channel inactive and the driver blocks in `i2s_channel_write` forever.
- **`TX_BCK_DIV_NUM` holds divider-1.** IDF programs 7 for a /8. Using the raw
  value gives 18.3 kHz instead of 16 kHz.
- **`OUT_SUC_EOF_DES_ADDR` must be latched on an OUT EOF descriptor.** The TX
  callback reads it back to find the buffer that just completed; leaving it 0
  makes the driver dereference a bad pointer and panic (`LoadProhibited` in
  `i2s_dma_tx_callback`). The RX path already did this.

## Build note (no root, static deps)

Building `qemu-system-xtensa` / `libqemu-xtensa.so` against a self-built static
glib/libgcrypt needs one extra step: meson caches libgcrypt's `pkg-config`
result, so the final link misses `-lgpg-error` and fails with undefined
`gpg_err_code_from_errno`. Add `-lgpg-error` to the generated response file and
link it directly:

```
ninja -j2 qemu-system-xtensa      # fails at the link only
sed -i 's#libgcrypt.a -lrt#libgcrypt.a -lgpg-error -lrt#' qemu-system-xtensa.rsp
cc -m64 @qemu-system-xtensa.rsp   # -> qemu-system-xtensa
# the library the worker loads: same objects, drop main.c.o, add -shared
sed -e 's#^ -o qemu-system-xtensa # -o libqemu-xtensa.so -shared #' \
    -e 's#qemu-system-xtensa.p/system_main.c.o ##' qemu-system-xtensa.rsp > libqemu.rsp
cc -m64 @libqemu.rsp
```

The full dependency recipe is on `feat/qemu-build-recipe`.

## Not modelled

PDM, slave mode, LCD/camera (separate `feat/qemu-lcd-cam`), pad-level BCLK/WS
toggling (hosts resolve pads through the GPIO matrix), 8/12/20-bit odd FIFO
widths, and the X/YN1 refinement of the fractional mclk divider beyond
`(2x+yn1)/(2z+yn1)`.

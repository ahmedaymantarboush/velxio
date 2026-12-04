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
  `i2s-device/` (branch feat/qemu-i2s-device). Apply the device patches first -
  `i2s-device/0001` (the GDMA streaming API), then `i2s-device/0002` (the
  controller) - and this wiring patch after them. That is the order
  `.github/workflows/build-libqemu.yml` uses and the order the release build was
  tested in.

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

## Hearing the MAX98357A and speaking into the INMP441

The I2S library only carries samples between the guest and the worker. Two more
pieces put them on the machine you are sitting at, and both are switches you
turn on in the app:

1. A patched `libqemu-xtensa` with the I2S ABI (see above). Without it the
   amplifier and the capsule still model their pins, clocks and sample slots,
   but nothing is ever clocked out or pulled in, so there is nothing to hear.
2. The part's own button under the symbol:
   - **SPK** on the MAX98357A opens an `AudioContext` and plays every block the
     amplifier decodes. It lights green while playing, amber while the browser
     is opening the device, red if the browser refused (a blocked autoplay
     policy, or no audio device).
   - **MIC / TONE / FILE** on the INMP441 choose what the capsule hears: the
     machine's microphone through `getUserMedia`, a 1 kHz test tone, or an audio
     file you pick, looped. The live one is lit; clicking it again stops it and
     the capsule falls back to its own synthetic signal.

Both are off until clicked, because browsers only allow an `AudioContext` or a
microphone to start from a user gesture. A part placed on the canvas is silent.
The simulation keeps its own timing: blocks are scheduled against the audio
clock with a 60 ms lead, and a block that arrives with more than half a second
already queued is dropped rather than played late.

## What the release builds, and the opt-in extras

The published release `qemu-1.2.12-s3wifi-r1` builds exactly eight patches from
`qemu-source-31ac3334`, in this order (the list is in
`.github/workflows/build-libqemu.yml`):

1. `0005-esp32s3-spimem-psram-bounds.patch`
2. `0009-esp32s3-i2c1-controller.patch`
3. `i2s-device/0001` (GDMA streaming API), `i2s-device/0002` (I2S std-mode)
4. `0001-esp32s3-i2s-wiring.patch`
5. `lcd-cam/0001` (device), `lcd-cam/0002` (wiring)
6. `0010-esp32s3-wifi-mac.patch` (S3 Wi-Fi MAC, plus the GDMA descriptor-walk fix)

`scripts/build-qemu.sh` applies that set by default (`QEMU_PATCH_SET=release`),
so a macOS or arm64 source build comes from the same source as the library the
image downloads. Verified 2026-12-03: the script's default set on a fresh
extract of the archive gives a tree with 0 differing files against the release's
own patch list applied to the same extract. This is source parity only: no build
of either tree was run for it, and no macOS build of the release set has been
done by anyone yet. That is the same source, not a
byte-identical binary — compiler, libc and host still differ — and the release's
Linux `.so` (22,566,912 bytes, sha256 `28ed7e8a…`) remains the thing the image
pins and checks.

The older combined build (stripped `libqemu-xtensa.so-2423378b`, sha256
`5574f4366b1c21f0d59c03d10b6068dcb13fe5c9cb5e74f36ae61aaebd49a69c`) carried S3
fixes the release does **not** have. They are still here and still apply, but as
an opt-in set, because they change emulator behaviour:

- `s3-i2c/0001` + `s3-i2c/src` — the series-B native I2C master device
  (`hw/misc/esp32s3_i2c.c`, two instances, full S3 register map) instead of
  `0009`, which maps I2C1 onto the existing `picsimlab_i2c` device.
- `0002` 160 MHz CPU clock, `0003` LEDC pad edges, `0004` I2C pad edges (needs
  series B), `0006` GPSPI TRANS_DONE IRQ, `0007` GPIO input-pull reads, `0008`
  RMT TX and touch counters.

```
QEMU_PATCH_SET=legacy ./scripts/build-qemu.sh
```

The legacy set is neither a superset nor a subset of the release: it leaves out
`0009` and applies `0005` in its late list instead of first.

Verified the same day: the legacy set gives 0 differing files against the tree
the combined build was made from. What the difference costs, concretely (known-gaps KG-016): a
release-source build ticks CCOUNT at 40 MHz (IDF/ROM delays run 4x long), a
floating `INPUT_PULLUP` pad reads 0, LEDC and I2C pad waveforms are not laid out
on the pads, GPSPI2 transactions never raise TRANS_DONE, and there is no RMT or
touch device. Nothing the app does today needs them — the r4 library booted the
S3, streamed I2S both directions and captured OV2640 on I2C0 and OV3660 on I2C1.

## CPU clock patch

`0002-esp32s3-cpu-clock-160mhz.patch` (top-level, apply after the combined series): the S3 core
declared `clock_freq_khz = 40000` (the XTAL), so CCOUNT ticked at 40 MHz while IDF and the ROM
delay loop assume 160 MHz. Every CCOUNT-based delay ran 4x long (`esp_rom_delay_us(1000)` took
4.5 ms; FreeRTOS tick delays likewise). Now 160000. Not in the release build: `QEMU_PATCH_SET=legacy scripts/build-qemu.sh` applies it.

## LEDC pad edges (opt-in)

`0003-ledc-pad-edges-opt-in.patch` (top-level, after 0002): with `VELXIO_LEDC_EDGES=1` in the QEMU
process environment, each LEDC channel runs a virtual-clock timer (period from the timer frequency,
high time from the duty) and puts the level on every pad whose GPIO-matrix output select is that
channel's signal (73 + channel on the S3) through the same `picsimlab_write_pin` path as GPIO
writes. Default off. Measured: 1000 Hz, 25% duty gives 1.0000 ms period and 0.2503 ms high.

## I2C pad edges (opt-in)

`0004-s3-i2c-pad-edges-opt-in.patch` (after 0003, applies on top of `s3-i2c/0001`): with
`VELXIO_I2C_EDGES=1`, the S3 I2C master lays out the SCL/SDA levels of each transfer (START,
8 data bits + ACK per byte, STOP, repeated START) on the virtual clock and replays them with a timer
to the pads whose GPIO-matrix output select is I2CEXTn_SCL_OUT / SDA_OUT (89/90 for port 0, 91/92
for port 1). Bit time = (SCL_LOW_PERIOD + SCL_HIGH_PERIOD + WAIT_HIGH) / (I2C source clock /
(SCLK_DIV_NUM + 1)). Default off. Limits: the register model still finishes the whole command list
instantly (the interrupt does not wait for the waveform), so the waveform lags the driver's view of
the transfer; no clock stretching and no arbitration; the SDA level during an ACK is what the
modelled slave answered (low = ACK), not a wired-AND of a real bus. Measured: 100 kHz driver
setting gives 100.2 kHz on SCL, address byte 0x78 (0x3C write).

## 0006-esp32s3-gpspi-trans-done-irq.patch

ESP32-S3 GPSPI2 (IDF `spi_master`) never completed a transaction. Three causes, all fixed here:

1. `esp32s3_gpspi.c` had the interrupt registers at the wrong offsets. Per IDF v5.5.4
   `spi_struct.h`: DMA_INT_ENA 0x34, DMA_INT_CLR 0x38, DMA_INT_RAW 0x3C, DMA_INT_ST 0x40,
   DMA_INT_SET 0x44, TRANS_DONE = bit 12. The model returned 0 for RAW, so
   `spi_ll_usr_is_done()` was never true. It now sets TRANS_DONE when a transaction ends and
   drives a level IRQ from `RAW & ENA`.
2. GPSPI2's IRQ was not connected. It now goes to `ETS_SPI2_INTR_SOURCE` (21).
3. `esp32s3_intc.c` lost level interrupts raised while their source was disabled
   (`esp_intr_disable` parks the source on the "unmapped" line, and the later map write did not
   re-evaluate the pending level). It now remembers each source's level and re-routes it when
   the map entry changes. The IDF SPI driver kicks its ISR through INT_SET while the interrupt
   is disabled, so this was the reason `spi_device_transmit()` hung forever.

Limits: CPU-buffer (non-DMA) transfers up to 64 bytes only; no GDMA mode, no command/address/
dummy phases on the wire, no real MISO (reads 0xFF), SPI3 (HSPI) is not instantiated.

## Input pull-up / pull-down reads

`0007-esp32-input-pull-reads.patch` (top-level, applied after `0006-esp32s3-gpspi-trans-done-irq.patch`): GPIO_IN reads on the
picsimlab machines now apply the configured internal pull when nothing drives the
pad. Before this, `gpio_get_level()` on a floating `INPUT_PULLUP` pin read 0
(measured: GPIO15 on both chips, pin_matrix PULLS phase). The GPIO device
(hw/gpio/esp32_gpio.c, shared by both chips) tracks host-driven pads
(`qemu_picsimlab_set_pin`) and output-enabled pads — both keep their real level;
every other pad reads 1 with a pull-up and 0 with a pull-down. Where the pull
configuration comes from is per machine, through a hook the machine installs:

- classic `esp32-picsimlab`: RTC-capable pads from the RTC_IO backing store
  (RUE bit 27 / RDE bit 28; X32P bits 22/23), because IDF routes those pulls
  through RTC_IO (measured `RTC_IO_TOUCH_PAD3 = 0x8000000` for
  `gpio_pullup_en(15)`); all other pads from IO_MUX FUN_WPU/FUN_WPD (bits 8/7).
- `esp32s3-picsimlab`: all pads from the S3 IO_MUX per-GPIO storage (bits 8/7).

The hook symbol `picsimlab_pad_pull` is defined in shared `hw/gpio/esp32_gpio.c`
(not in an xtensa machine file): `esp32_gpio.c` also builds into the riscv32
target, so defining it xtensa-side leaves the riscv32 link with an undefined
reference. The machine files declare it `extern` and install their callback.

Limits: a pad the host has driven stays "driven" (there is no release call), so a
later pull no longer changes its read; on the S3, pulls set only through the
rtc_gpio_* API (RTC_IO_TOUCH_PADn regs, not modelled) do not apply — the
gpio_config() path does; open-drain interaction is not modelled; plain (non
picsimlab) machines see no behaviour change.

The same patch fixes two host-injection bugs found while verifying the pulls:

- `qemu_picsimlab_set_pin()` now runs under the BQL. It is called from the
  simulator's host thread, and with GPIO interrupts armed it used to abort
  QEMU (`tcg_handle_interrupt: assertion failed: (bql_locked())`), killing
  any run that injected a pin edge (same pattern as the existing
  esp32s3_picsimlab_uart_receive path).
- Edge detection on a pulled pad now starts from the pulled level. Before,
  the latch sat at 0 while a pulled-up pad read 1, so the first host-driven
  edge opposite the pull was silently dropped (measured: pin_matrix INPUT
  phase saw isr_count=1 for expect=2; after the fix isr_count=2).

ADC note (no patch needed): host-injected analog already works on both chips
through `qemu_picsimlab_set_apin` / `qemu_picsimlab_set_apin_waveform` (exported
by the pinned prebuilt lib). The classic SENS device and the S3 RTC-SENS stub
both convert the injected 0-3300 mV code through the IDF v5.5.4 calibration
curves (esp_adc_cal.c). A pin_matrix run with per-channel injections matched the
curve's expected raws within +/-1 code on every channel (see
esp32s3-pin-fixtures/README.md). Channels with nothing injected read 0.


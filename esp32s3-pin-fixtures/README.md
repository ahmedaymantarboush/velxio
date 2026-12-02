# pin_matrix fixture - ESP32-S3 / ESP32 per-pin and per-peripheral verification

One firmware pass over every pin function, each phase self-describing on
UART0 with `PV_` markers. Run it through `test/pin-verify/run_pins.py` and
line the markers up with observed pad/UART/I2C/SPI/RMT events. Built per
target with `build_pin_matrix.sh esp32s3|esp32` (needs ESP-IDF).

| Phase | Expected (by hand) | What proves it |
|---|---|---|
| PV_OUTSWEEP | one 200 us pulse per safe GPIO, in listed order (28 pins; 0/3/45/46 strapping last) | one edge pair per pin in the harness `edges` map |
| PV_LEDC | 8 channels, 1/2/4/8/16/32/64/128 kHz, duty 10..80% | pad edges per pin (VELXIO_LEDC_EDGES=1 lib) or LEDC duty regs |
| PV_PULLS | GPIO15 pullup reads 1, GPIO16 pulldown reads 0, both floating | firmware `level=` lines + IO_MUX WPU/WPD bits; needs qemu-patches/0007 (before it both read 0) |
| PV_ADC | ADC1 ch0-9 (GPIO1-10), ADC2 ch0-2 (GPIO11-13) read without error | `raw=` values vs the injection: run with `--script inject_adc_s3.json --inject-on-uart "PV_OUTSWEEP begin"` on S3 (use inject_adc_esp32.json and `--machine esp32-picsimlab` on classic; apin numbering differs per chip, see run_pins.py); injected pad mV are ADC1 ch0-9 = 100+300*ch, ADC2 ch0-2 = 250/1350/2450; expected raws come from the chip's IDF v5.5.4 calibration curve (S3 ADC1: 114,467,836,1208,1580,1949,2320,2695,3088,3524; S3 ADC2: 284,1623,2993; classic ADC1 ch0-7: 0,320,693,1065,1437,1810,2182,2555, ch8/9 config_err as on hardware; classic ADC2: 151,1513,2874), tolerance +/-1 code |
| PV_TOUCH | T1-T9 read without error | `raw=` values or a not-emulated row |
| PV_RMT | 4 WS2812 LEDs, GRB 221133 / 554466 / 887799 / BBAACC at 10 MHz | harness RMT events decode to the same 12 bytes |
| PV_SPI | SPI2 TX DE AD BE EF at 1 MHz mode 0, MOSI=13 SCK=14 CS=17 | harness SPI events carry exactly those 4 bytes |
| PV_UART1 | "PV_UART1_WIRE_OK" on GPIO18 at 115200 | UART TX events / pad decode |
| PV_INPUT | 2 injected falling edges on GPIO2 -> isr_count=2; GPIO21 injected high -> level=1 | firmware `isr_count=` and `level=` lines |

Injection script for PV_INPUT: inject_input.json (times assume the earlier
phases take about 8 s; adjust to the observed PV_INPUT ready timestamp).

## Results - 2026-12-02 (post-rebuild), libqemu-xtensa e20fb51f (release qemu-assets-linux-x86_64-e20fb51f, Linux x86_64 only), patches 0001-0008, IDF v5.5.4

Full matrix rerun on all 3 boards against the rebuilt lib (all of 0006/0007/0008 in). Captures:
`test/pin-verify/results-esp32s3.json`, `results-esp32.json`, `results-esp32s3-octal.json` (input runs),
`results-esp32s3-adc.json` / `results-esp32s3-touch.json` / `results-esp32-adc.json` / `results-esp32-touch.json` (injection runs).

| Function | ESP32-S3 | ESP32 classic (ESP32-CAM) | ESP32-S3-CAM (octal) |
|---|---|---|---|
| GPIO output, every safe pin | WORKS: 29/29 | WORKS: 20/20 | WORKS (--psram-mb 8 --psram-octal) |
| GPIO input + interrupt | WORKS: isr_count=2/2, read level=1 | WORKS: 2/2, level=1 | WORKS: 2/2 |
| Pull-up/down readback (0007) | WORKS: gpio15 pullup reads 1, gpio16 pulldown reads 0 | WORKS: 15->1, 16->0 | - |
| ADC host injection (0007 set_apin) | WORKS: injected raws land exactly (adc1 ch0-9: 114/467/836/1208/1579/1950/2320/2695/3089/3525; adc2 ch0-2: 284/1623/2992) | WORKS: ramp 320..2874 lands; gpio9/10 report config_err, correct (not ADC pins on classic) | - |
| Touch host-set (0008 set_touch) | WORKS: pads 1/2/5 read 31000/24000/40000 after set, others stay 20000 | WORKS: pads 1/2 read 31000/24000 after set (baseline ~1500) | - |
| RMT (WS2812) TX | WORKS: 97 events, decode to the 4 GRB pixels sent (0008) | WORKS: 97 events | - |
| SPI2 master TX | WORKS: polling transmit completes, tx=0 bytes=DEADBEEF (0006) | WORKS: 3 spi_events, DE AD BE EF observed | WORKS: tx=0 bytes=DEADBEEF |
| UART1 TX / UART2 TX | WORKS / WIRE_OK | WORKS / WIRE_OK | - |
| Octal PSRAM | n/a | n/a | WORKS: 8MB, 1048576-word pattern 0 mismatches, byte writes + memcpy verified |

Injection runs: `--script esp32s3-pin-fixtures/inject_adc_{s3,esp32}.json --inject-on-uart 'PV_OUTSWEEP begin'`, `--script esp32s3-pin-fixtures/touch_inject.json --inject-on-uart 'PV_TOUCH ready'`, `--script esp32s3-pin-fixtures/inject_input_idlehigh.json --inject-on-uart 'PV_INPUT ready'`.

## (superseded) Results - 2026-12-02, libqemu-xtensa f6e59c7f (release qemu-assets-linux-x86_64-f6e59c7f), IDF v5.5.4

Pre-rebuild baseline, kept for history. Every gap in this table is closed in the post-rebuild section above.

Run: `python3 test/pin-verify/run_pins.py esp32s3-pin-fixtures/out/pin_matrix_<T>.flash.bin 25 --rom-dir prebuilt/qemu --lib prebuilt/qemu/libqemu-xtensa.so [--machine esp32-picsimlab --gpio-count 40] --out result.json`
Raw captures: `test/pin-verify/results-esp32s3.json`, `test/pin-verify/results-esp32.json`.

| Function | ESP32-S3 | ESP32 classic (ESP32-CAM) | ESP32-S3-CAM (octal) |
|---|---|---|---|
| GPIO output, every safe pin | WORKS: 29/29 pins, edge pairs observed per pin (incl. strapping 0/3/45/46 post-boot) | WORKS: 20/20 pins (34-39 input-only, 40+ absent: config_err is correct) | WORKS (needs --psram-mb 8 --psram-octal; same fixture, octal boot) |
| GPIO input + interrupt | WORKS: isr_count=2/2 falling edges, read level=1 (idle-high script; fixed in harness, see update below) | WORKS: isr_count=2/2, level=1 | - |
| LEDC PWM | ch0-6 configure + run (ch7: no free timer left, correct) | same driver path | - |
| Pull-up/down readback | pulldown OK; PULL-UP GAP: GPIO15 with pullup reads 0 (floating input never rises) | same | - |
| ADC | all ADC1 ch0-9 + ADC2 ch0-2 read without error but raw=0 always (no analog model) | same | - |
| Touch | reads return raw=0 err=0 (no touch model) | err=259 (no touch model) | - |
| RMT (WS2812) | TX accepted (err=0) but model emits NO RMT events | WORKS: 97 events; batch decodes to the 12 GRB bytes sent | - |
| SPI2 master TX | PARTIAL/BROKEN: bus+device init OK, polling transmit never completes, model emits no bytes | PARTIAL: model emits exactly DE AD BE EF at 1 MHz, but polling completion never fires (firmware hangs) | - |
| UART1 TX (GPIO18) | WORKS: 17-byte marker written | WORKS | - |
| UART2 TX (GPIO17) | WORKS: 17-byte marker written | WORKS | - |
| Octal PSRAM boot | n/a | n/a | WORKS as a functional model: 8MB detected, memtest OK, PV_PSRAM pattern 1048576 words 0 mismatches, byte writes + memcpy verified. Was a harness gap (run_pins.py never passed -m/is_octal), not a QEMU gap. Capture: test/pin-verify/results-esp32s3-octal.json |

### Gap repro commands (for the fixer branches)

1. ~~Octal PSRAM~~ FIXED (harness side): run_pins.py now takes `--psram-mb 8 --psram-octal` (the worker already passed both). See test/pin-verify/octal-psram-evidence.md.
2. S3 SPI: run the esp32s3 image (phase_spi is last): firmware hangs in `spi_device_polling_transmit`, harness `spi_events` stays empty. Classic emits the 4 TX bytes but still never completes.
3. ADC + pull-up: any run: all `PV_ADC ... raw=0`, and `PV_PULLS pullup_gpio=15 level=0 expect=1`.
4. ~~GPIO input/interrupt injection crash~~ FIXED (harness side): run_pins.py holds the BQL around injected edges, like the worker's set_pin (issue #273). See the update below.

### Update - GPIO input + interrupt injection (gap 4) fixed in the harness

Root cause: harness bug, not a QEMU bug. `test/pin-verify/run_pins.py` called `qemu_picsimlab_set_pin` from its injector thread without the Big QEMU Lock. With a GPIO ISR armed, the injected edge raises a guest interrupt from that thread and TCG aborts (`tcg_handle_interrupt: assertion failed: (bql_locked())`). The production worker (`esp32_worker.py`, `set_pin` command, issue #273) already takes `bql_lock_impl`/`bql_unlock` around the call, so the app is not affected. The harness now does the same.

Results, libqemu f6e59c7f, IDF v5.5.4 images:

| Board | script | before | after |
|---|---|---|---|
| ESP32-S3 | inject_input.json | abort 134 at first edge | exit 0, isr_count=1, read_gpio=21 level=1 |
| ESP32-S3 | inject_input_idlehigh.json | abort 134 | exit 0, isr_count=2 (expect 2), read_gpio=21 level=1 |
| ESP32 classic | inject_input.json | abort 134 | exit 0, isr_count=1 |
| ESP32 classic | inject_input_idlehigh.json | abort 134 | exit 0, isr_count=2 (expect 2) |

Why `inject_input.json` gives 1 and not 2: the pulled-up input floats at 0 in the model (the pull-up gap, gap 3), so the script's first "0" is not a falling edge. `inject_input_idlehigh.json` drives the idle-high level first (what an external pull-up does) and gets the expected 2. Once the pull-up fix lands, `inject_input.json` should also give 2.

4. GPIO input/interrupt injection crash: add `--script esp32s3-pin-fixtures/inject_input.json --inject-on-uart 'PV_INPUT ready'` to any run: the first injected edge aborts the emulator with `tcg_handle_interrupt: assertion failed: (bql_locked())` (both the f6e59c7f release lib and the older cached lib). Blocks INPUT/ISR verification on all boards.

### S3 RMT + touch model (patch 0008-esp32s3-rmt-touch.patch)

- S3 RMT TX: before 0 events, after 97 events on channel 0 whose decode is the 4 pixels 221133/554466/887799/BBAACC (GRB), same as classic. Not modelled: RX channels, carrier, DMA, loop/continuous mode, sync groups.
- Touch: `qemu_picsimlab_set_touch(pad, raw)` (S3 T1..T14, 22-bit counter, 0xffffffff = back to idle 20000; classic T0..T9, 16-bit, 0 = idle default ~1500+jitter). Run: `--script esp32s3-pin-fixtures/touch_inject.json --inject-on-uart 'PV_TOUCH ready'`. S3 result: base 20000 on all pads, after 31000/24000/40000 on pads 1/2/5, others 20000. Classic: after 31000/24000/40000, others ~1500. Idle values are representative, not calibrated on real pads. The classic fixture now starts the touch filter (before: err=259 because the driver's filter was never running).


# pin_matrix fixture - ESP32-S3 / ESP32 per-pin and per-peripheral verification

One firmware pass over every pin function, each phase self-describing on
UART0 with `PV_` markers. Run it through `test/pin-verify/run_pins.py` and
line the markers up with observed pad/UART/I2C/SPI/RMT events. Built per
target with `build_pin_matrix.sh esp32s3|esp32` (needs ESP-IDF).

| Phase | Expected (by hand) | What proves it |
|---|---|---|
| PV_OUTSWEEP | one 200 us pulse per safe GPIO, in listed order (28 pins; 0/3/45/46 strapping last) | one edge pair per pin in the harness `edges` map |
| PV_LEDC | 8 channels, 1/2/4/8/16/32/64/128 kHz, duty 10..80% | pad edges per pin (VELXIO_LEDC_EDGES=1 lib) or LEDC duty regs |
| PV_PULLS | GPIO15 pullup reads 1, GPIO16 pulldown reads 0, both floating | firmware `level=` lines + IO_MUX WPU/WPD bits |
| PV_ADC | ADC1 ch0-9 (GPIO1-10), ADC2 ch0-2 (GPIO11-13) read without error | `raw=` values; honest row for what the model returns |
| PV_TOUCH | T1-T9 read without error | `raw=` values or a not-emulated row |
| PV_RMT | 4 WS2812 LEDs, GRB 221133 / 554466 / 887799 / BBAACC at 10 MHz | harness RMT events decode to the same 12 bytes |
| PV_SPI | SPI2 TX DE AD BE EF at 1 MHz mode 0, MOSI=13 SCK=14 CS=17 | harness SPI events carry exactly those 4 bytes |
| PV_UART1 | "PV_UART1_WIRE_OK" on GPIO18 at 115200 | UART TX events / pad decode |
| PV_INPUT | 2 injected falling edges on GPIO2 -> isr_count=2; GPIO21 injected high -> level=1 | firmware `isr_count=` and `level=` lines |

Injection script for PV_INPUT: inject_input.json (times assume the earlier
phases take about 8 s; adjust to the observed PV_INPUT ready timestamp).

## Results - 2026-12-02, libqemu-xtensa f6e59c7f (release qemu-assets-linux-x86_64-f6e59c7f), IDF v5.5.4

Run: `python3 test/pin-verify/run_pins.py esp32s3-pin-fixtures/out/pin_matrix_<T>.flash.bin 25 --rom-dir prebuilt/qemu --lib prebuilt/qemu/libqemu-xtensa.so [--machine esp32-picsimlab --gpio-count 40] --out result.json`
Raw captures: `test/pin-verify/results-esp32s3.json`, `test/pin-verify/results-esp32.json`.

| Function | ESP32-S3 | ESP32 classic (ESP32-CAM) | ESP32-S3-CAM (octal) |
|---|---|---|---|
| GPIO output, every safe pin | WORKS: 29/29 pins, edge pairs observed per pin (incl. strapping 0/3/45/46 post-boot) | WORKS: 20/20 pins (34-39 input-only, 40+ absent: config_err is correct) | NOT RUNNABLE: octal PSRAM not emulated, app aborts at boot |
| GPIO input + interrupt | BLOCKED: harness pin-injection crashes qemu (below) | BLOCKED: same crash | - |
| LEDC PWM | ch0-6 configure + run (ch7: no free timer left, correct) | same driver path | - |
| Pull-up/down readback | pulldown OK; PULL-UP GAP: GPIO15 with pullup reads 0 (floating input never rises) | same | - |
| ADC | all ADC1 ch0-9 + ADC2 ch0-2 read without error but raw=0 always (no analog model) | same | - |
| Touch | reads return raw=0 err=0 (no touch model) | err=259 (no touch model) | - |
| RMT (WS2812) | TX accepted (err=0) but model emits NO RMT events | WORKS: 97 events; batch decodes to the 12 GRB bytes sent | - |
| SPI2 master TX | PARTIAL/BROKEN: bus+device init OK, polling transmit never completes, model emits no bytes | PARTIAL: model emits exactly DE AD BE EF at 1 MHz, but polling completion never fires (firmware hangs) | - |
| UART1 TX (GPIO18) | WORKS: 17-byte marker written | WORKS | - |
| UART2 TX (GPIO17) | WORKS: 17-byte marker written | WORKS | - |
| Octal PSRAM boot | n/a | n/a | NOT EMULATED: ROM "PSRAM chip is not connected, or wrong PSRAM line mode" retries, then cpu_start "Failed to init external RAM" aborts. Patch 0005 verified: no more emulator crash |

### Gap repro commands (for the fixer branches)

1. Octal PSRAM (S3-CAM): `./build_pin_matrix.sh esp32s3octal`, run 60 s. Boot log shows the `octal_psram` probe failing, then the app abort in `cpu_start`.
2. S3 SPI: run the esp32s3 image (phase_spi is last): firmware hangs in `spi_device_polling_transmit`, harness `spi_events` stays empty. Classic emits the 4 TX bytes but still never completes.
3. ADC + pull-up: any run: all `PV_ADC ... raw=0`, and `PV_PULLS pullup_gpio=15 level=0 expect=1`.
4. GPIO input/interrupt injection crash: add `--script esp32s3-pin-fixtures/inject_input.json --inject-on-uart 'PV_INPUT ready'` to any run: the first injected edge aborts the emulator with `tcg_handle_interrupt: assertion failed: (bql_locked())` (both the f6e59c7f release lib and the older cached lib). Blocks INPUT/ISR verification on all boards.

### S3 RMT + touch model (patch 0008-esp32s3-rmt-touch.patch)

- S3 RMT TX: before 0 events, after 97 events on channel 0 whose decode is the 4 pixels 221133/554466/887799/BBAACC (GRB), same as classic. Not modelled: RX channels, carrier, DMA, loop/continuous mode, sync groups.
- Touch: `qemu_picsimlab_set_touch(pad, raw)` (S3 T1..T14, 22-bit counter, 0xffffffff = back to idle 20000; classic T0..T9, 16-bit, 0 = idle default ~1500+jitter). Run: `--script esp32s3-pin-fixtures/touch_inject.json --inject-on-uart 'PV_TOUCH ready'`. S3 result: base 20000 on all pads, after 31000/24000/40000 on pads 1/2/5, others 20000. Classic: after 31000/24000/40000, others ~1500. Idle values are representative, not calibrated on real pads. The classic fixture now starts the touch filter (before: err=259 because the driver's filter was never running).

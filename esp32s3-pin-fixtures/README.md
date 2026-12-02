# pin_matrix fixture - ESP32-S3 / ESP32 per-pin and per-peripheral verification

One firmware pass over every pin function, each phase self-describing on
UART0 with `PV_` markers. Run it through `test/pin-verify/run_pins.py` and
line the markers up with observed pad/UART/I2C/SPI/RMT events. Built per
target with `build_pin_matrix.sh esp32s3|esp32` (needs ESP-IDF).

| Phase | Expected (by hand) | What proves it |
|---|---|---|
| PV_OUTSWEEP | one 200 us pulse per safe GPIO, in listed order (28 pins; 0/3/45/46 strapping last) | one edge pair per pin in the harness `edges` map |
| PV_LEDC | 8 channels, 1/2/4/8/16/32/64/128 kHz, duty 10..80% | pad edges per pin (VELXIO_LEDC_EDGES=1 lib) or LEDC duty regs |
| PV_PULLS | GPIO15 pullup reads 1, GPIO16 pulldown reads 0, both floating | firmware `level=` lines + IO_MUX WPU/WPD bits; needs qemu-patches/0006 (before it both read 0) |
| PV_ADC | ADC1 ch0-9 (GPIO1-10), ADC2 ch0-2 (GPIO11-13) read without error | `raw=` values vs the injection: run with `--script inject_adc_s3.json --inject-on-uart "PV_OUTSWEEP begin"` on S3 (use inject_adc_esp32.json and `--machine esp32-picsimlab` on classic; apin numbering differs per chip, see run_pins.py); injected pad mV are ADC1 ch0-9 = 100+300*ch, ADC2 ch0-2 = 250/1350/2450; expected raws come from the chip's IDF v5.5.4 calibration curve (S3 ADC1: 114,467,836,1208,1580,1949,2320,2695,3088,3524; S3 ADC2: 284,1623,2993; classic ADC1 ch0-7: 0,320,693,1065,1437,1810,2182,2555, ch8/9 config_err as on hardware; classic ADC2: 151,1513,2874), tolerance +/-1 code |
| PV_TOUCH | T1-T9 read without error | `raw=` values or a not-emulated row |
| PV_RMT | 4 WS2812 LEDs, GRB 221133 / 554466 / 887799 / BBAACC at 10 MHz | harness RMT events decode to the same 12 bytes |
| PV_SPI | SPI2 TX DE AD BE EF at 1 MHz mode 0, MOSI=13 SCK=14 CS=17 | harness SPI events carry exactly those 4 bytes |
| PV_UART1 | "PV_UART1_WIRE_OK" on GPIO18 at 115200 | UART TX events / pad decode |
| PV_INPUT | 2 injected falling edges on GPIO2 -> isr_count=2; GPIO21 injected high -> level=1 | firmware `isr_count=` and `level=` lines |

Injection script for PV_INPUT: inject_input.json (times assume the earlier
phases take about 8 s; adjust to the observed PV_INPUT ready timestamp).

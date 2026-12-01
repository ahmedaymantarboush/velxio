# Simulator accuracy tests

Each case below has a value computed by hand from physics, datasheets or the chip's own
arithmetic, and a value measured in the running simulator. The app is the real frontend and
backend (Vite dev server + the FastAPI backend + the QEMU workers); only `/compile/start` and
`/compile/status/*` are stubbed so a prebuilt firmware image or hand-assembled hex is flashed
instead of compiling. Everything else - canvas import, wiring, the board simulator, the
electrical engine, the serial monitor, the camera and SD models - is the product code.

Run: `. ~/work/svc.sh` (starts backend 8001 + vite 5173) then `node <script>` in this directory.
Screenshots land in `/downloads/shots/acc/`.

Tolerance is stated per row. `tol` in the result JSON is the relative tolerance, or an absolute
one where the quantity is a count (ACK/NACK, bytes, pixel size).

## Results

49 checks, 49 pass.

### Ohm's law, divider, LED (results-analog.json) - screenshot T1-ohm-divider, T3-led-resistor

| Check | Expected (by hand) | Measured | Tolerance | Result |
|---|---|---|---|---|
| Series 1k + 2k2 across a 9 V battery, branch current | 9 / 3200 = 2.8125 mA | 2.8116 mA (0.03% low) | 1% | pass |
| Voltage across the 2k2 | 9 x 2200/3200 = 6.1875 V | 6.1842 V (0.05% low) | 1% | pass |
| Voltage across the 1k | 9 x 1000/3200 = 2.8125 V | 2.8116 V (0.03% low) | 1% | pass |
| Red LED + 330 R from 9 V, current from the diode equation (Is = 1e-20, n = 1.7, 1.5 R battery ESR) | 21.55 mA | 21.55 mA | 2% | pass |
| Same circuit, LED forward voltage vs the datasheet band 1.8-2.2 V (midpoint 2.0 V) | 2.0 V | 1.856 V (7.2% low) | 10% | pass, see deviation 1 |
| Same circuit, sanity check with Ohm's law at Vf = 2.0 V | 21.2 mA | 21.55 mA | 2% | pass |

### RC charge time constant (results-rc.json) - screenshot T4-rc-step

Uno D8 -> 10 k -> 1 uF -> GND, 0 -> 5 V step, tau = 10 ms.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| Capacitor voltage at t = tau | 5(1 - e^-1) = 3.161 V | 3.1547 V (0.19% low) | 1% | pass |
| Capacitor voltage at t = 2 tau | 5(1 - e^-2) = 4.323 V | 4.3170 V (0.15% low) | 1% | pass |
| Time to reach 63.2% of 5 V | 10.00 ms | 10.03 ms (0.29% late) | 2% | pass |
| Time to reach 90% of 5 V | 2.303 tau = 23.03 ms | 23.15 ms (0.54% late) | 2% | pass |
| Final value after settling | 5.000 V | 4.9948 V | 1% | pass |

### PWM duty -> average voltage and motor rpm (results-pwm.json) - screenshot T10-ledc-pwm

ESP32-S3 LEDC, GPIO 5, 20 kHz, 10-bit, driving the RCD1027 motor driver.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| 0% duty: average voltage on the motor node | 0.0000 V | 0.0000 V | 2% / 5 mV | pass |
| 25% duty (256/1023): average voltage | 0.2502 x 3.3 = 0.8258 V | 0.8257 V | 2% / 5 mV | pass |
| 50% duty (512/1023): average voltage | 1.6516 V | 1.6516 V | 2% / 5 mV | pass |
| 75% duty (768/1023): average voltage | 2.4774 V | 2.4773 V | 2% / 5 mV | pass |
| 100% duty (1023/1023): average voltage | 3.3000 V | 3.3000 V | 2% / 5 mV | pass |
| Motor rpm at 25% of the 100% duty value | 3059.7 rpm | 3059 rpm | 2% | pass |
| Motor rpm at 50% | 6119.5 rpm | 6120 rpm | 2% | pass |
| Motor rpm at 75% | 9179.2 rpm | 9179 rpm | 2% | pass |
| rpm vs duty passes through the origin | intercept 0 rpm | -0.5 rpm | < 1% of 12227 rpm | pass |
| rpm vs duty is linear | R^2 = 1.000 | R^2 = 1.0000000 | 0.001 | pass |
| rpm per unit duty from the fit | 12227 rpm (the 100% value) | 12227.6 rpm | 2% | pass |

The average voltage is read from the electrical engine's solved node voltage for the motor
node (`useElectricalStore().nodeVoltages`), not computed from the commanded duty; the commanded
duty only appears in the expected column.

### AVR GPIO toggle timing (results-toggle.json) - screenshot T5-avr-toggle

Hand-assembled AVR hex: an LDI + a 65536-iteration decrement/branch loop driving D8.

| Check | Expected (cycle count / 16 MHz) | Measured | Tolerance | Result |
|---|---|---|---|---|
| High time | (2 + 65535 x 4 + 1) cycles = 16.3841 ms | 16.3842 ms | 1% | pass |
| Period | 2 x 262144 cycles = 32.7680 ms | 32.7684 ms | 1% | pass |
| Frequency | 30.5176 Hz | 30.5172 Hz | 1% | pass |

Measured from the board simulator's own pin-change callback (`onPinChangeWithTime`), i.e. the
timestamps the simulator hands to the rest of the app.

### I2C addressing: ACK and NACK (results-i2c.json) - screenshots T6-i2c-with-oled, T6-i2c-no-oled

An ESP32-S3 I2C master fixture probes four addresses on SDA 8 / SCL 9 and reports the ACK bit.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| Probe 0x3C, SH1106 OLED wired on the bus | ACK = 1 | 1 | exact | pass |
| Probe 0x24, PN532 wired on the bus | ACK = 1 | 1 | exact | pass |
| Probe 0x30, nothing at that address | ACK = 0 | 0 | exact | pass |
| Probe 0x50, wrong address (an EEPROM address, nothing there) | ACK = 0 | 0 | exact | pass |
| Probe 0x3C after the SH1106 is deleted from the canvas | ACK = 0 | 0 | exact | pass |
| Probe 0x24 after the SH1106 is deleted (control: the bus still works) | ACK = 1 | 1 | exact | pass |

### INMP441 sound level vs SPL (results-mic.json) - screenshots T7-inmp441-74/94/104/114

A 1 kHz tone at four SPLs, read back as 24-bit I2S samples by an ESP32-S3 fixture. The model
under test: 94 dB SPL is -26 dBFS RMS, full scale at 120 dB SPL, 24-bit codes.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| 74 dB SPL: peak sample code | 59 457 | 60 571 (+1.87%) | 3% | pass |
| 74 dB SPL: RMS | -46.000 dBFS | -46.0007 dBFS | 0.5 dB | pass |
| 94 dB SPL: peak sample code | 594 573 | 595 672 (+0.19%) | 3% | pass |
| 94 dB SPL: RMS | -26.000 dBFS | -26.0002 dBFS | 0.5 dB | pass |
| 104 dB SPL: peak sample code | 1 880 203 | 1 881 152 (+0.05%) | 3% | pass |
| 104 dB SPL: RMS | -16.000 dBFS | -16.0000 dBFS | 0.5 dB | pass |
| 114 dB SPL: peak sample code | 5 945 725 | 5 946 891 (+0.02%) | 3% | pass |
| 114 dB SPL: RMS | -6.000 dBFS | -6.0000 dBFS | 0.5 dB | pass |

The +1.9% peak at 74 dB SPL is the capsule's own 33 dBA noise term riding on a small signal
(peak = tone peak + a noise excursion); it shrinks to +0.02% at 114 dB SPL. The first ~90 I2S
blocks of every run are silence while the channel starts; the test skips empty blocks, and
without that skip the RMS reads about 0.9 dB low - a measurement artefact, not a model error.

### SD card write then read back (results-sd.json) - screenshot T8-sd-readback

ESP32-S3 SDMMC fixture on the S3-CAM board's card slot: mount, write a string, close, reopen,
read back, compare.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| Card mounts | SDF_MOUNT_OK | SDF_MOUNT_OK, 32768 sectors x 512 B | exact | pass |
| Read back the bytes written | 24 B ("hello from velxio sd 42" + newline) | 24 B | exact | pass |
| Read-back payload identical to what was written | identical | identical | exact | pass |
| Round-trip verdict | SDF_RW_OK | SDF_RW_OK | exact | pass |

### OV3660 frame size (results-cam.json) - screenshot T9-ov3660-frame

ESP32-S3-CAM board, OV3660 over the LCD_CAM peripheral, QVGA JPEG request.

| Check | Expected | Measured | Tolerance | Result |
|---|---|---|---|---|
| Sensor id read back over SCCB | PID 0x3660 | 0x3660 | exact | pass |
| Frames delivered | at least one | frames at ~1 Hz | exact | pass |
| Frame width for the QVGA request | 320 px | 320 px | exact | pass |
| Frame height | 240 px | 240 px | exact | pass |
| JPEG start-of-image marker | 0xFFD8 | 0xFFD8 | exact | pass |
| Frame payload non-empty | > 100 B | 4139-4484 B | - | pass |

### ESP32-S3 GPIO toggle timing (toggleS3.mjs) - NOT RUN, fixture unbuilt

A fixture for this case was written (`esp32s3-i2s-fixtures/gpio_toggle`) but could not be built
here: this environment has no ESP-IDF and no `xtensa-esp32s3-elf` toolchain (`which idf.py` is
empty; nothing named `esp-idf`, `export.sh` or `xtensa-esp32s3-elf-gcc` exists on disk), so
`build_gpio_toggle.sh` has not produced `out/gpio_toggle.flash.bin`. `toggleS3.mjs` refuses to run
without that image and exits 2, so there are no rows for this case.

The fixture toggles GPIO 4 with `esp_rom_delay_us(1000)` - expected 1 ms high, 1 ms low, 2 ms
period, 500 Hz - and drives GPIO 5 from LEDC at 1000 Hz / 25% duty, expected 1 ms period and
250 us high. It prints those constants on UART0 (`GPIO_TOGGLE_START ...`). Once the image exists,
`node toggleS3.mjs` measures the edges the simulator reports and fills the same table format as
the cases above.

A fixture alone would not make the number trustworthy yet: S3 GPIO edges do reach the scope feed,
but they are stamped with the host's wall clock, not simulated time.
`frontend/src/simulation/Esp32Bridge.ts` handles `gpio_change` with
`this.onPinChangeWithTime?.(pin, state, performance.now())`, and its comment there says "QEMU
virtual time isn't surfaced across the WebSocket today". AVR edges are stamped from the emulated
CPU's cycle count, which is why the AVR rows above agree to 0.001%. Host jitter is larger than the
1 ms half period this case wants to measure, so the S3 measurement needs a virtual timestamp
carried in the `gpio_change` message from the QEMU side and used in the bridge - a QEMU and
backend change, not a frontend-only one.

Peripheral-driven pins emit no edges at all today: with the I2C master fixture running on the S3
and its transactions completing, a 10 s run recorded zero edges on SDA 8 and SCL 9, and the LEDC
motor fixture recorded zero edges on GPIO 5 over 9 s at 20 kHz. The hook itself works - the same
runs recorded edges on pins 27-32, 43 and 44.

## Deviations and failures

1. **LED forward voltage is low.** The red LED model settles at Vf = 1.856 V where a typical
   red LED datasheet quotes 1.8-2.2 V (midpoint 2.0 V). That is inside the datasheet band but
   7.2% below the midpoint, and it moves the current: 21.55 mA flows where a 2.0 V Vf would give
   21.2 mA. The current matches the diode equation solved with the model's own parameters
   (0.013% error), so the model is self-consistent; the parameter choice sits at the low end of
   the real part's spread.
2. **INMP441 peak code reads 1.9% high at low SPL.** Explained by the 33 dBA equivalent input
   noise that the model adds on purpose; not a scaling error (RMS matches to 0.001 dB at all four
   levels).
3. **ESP32-S3 GPIO toggle timing is not measured.** The fixture is written but could not be
   built here (no ESP-IDF or Xtensa toolchain), and even with it the S3 edge timestamps are host
   wall clock rather than simulated time. Details and the code references are in the S3 toggle
   section above. GPIO toggle timing is covered on the AVR path instead, where the timestamps are
   exact.
4. **Frame dimensions are reported by the driver, not decoded from the JPEG.** The width/height
   in `CAM_FRAME` come from the frame buffer the driver filled from the sensor's configured
   window; the test does not decode the JPEG's SOF0 to confirm 320x240 independently.

## Files

- `simlib.mjs` - open the real app, import a `.vlx` through the toolbar, stub `/compile`, click
  Run, read the electrical store, screenshot, and build pass/fail rows.
- `toggleS3.mjs` - the S3 GPIO/LEDC edge timing test (needs the unbuilt fixture image).
- `analog.mjs`, `rc.mjs`, `toggle.mjs`, `pwm.mjs`, `i2c.mjs`, `mic.mjs`, `sd.mjs`, `cam.mjs` -
  one per case group; each writes `results-*.json`.
- `gen.py` - writes the analog, RC and toggle `.vlx` projects; `hexgen.py` - hand-assembles the
  AVR hexes (no avr-gcc in this environment).
- `pwmdiag.mjs`, `pwmdiag2.mjs`, `edgehook.mjs`, `micdump.mjs` - diagnostics used to find the
  LEDC averaging path, the I2S start-up silence and the missing PWM edge callbacks.
- `projects/` - the `.vlx` canvases, including the S3 with and without the SH1106 and the four
  INMP441 SPL variants.

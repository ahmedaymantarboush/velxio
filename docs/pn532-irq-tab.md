# PN532 IRQ in the tab (AVR and the other tab-run boards)

Summary: the tab twin drives the same IRQ pad the worker drives, on the same
pin, with the same levels. This is one change in two halves; the worker's half
and every measurement behind both are in docs/pn532-irq-measurement.md.

What it is for: fidelity. The model now drives the IRQ line the datasheet
specifies (UM0701-02 §6.2.4, "data ready"), so a sketch that waits on that
line sees a level instead of a pin nobody drives.

What it does not do: fix a stall, or make any firmware faster. The IRQ model
was built when the pad was thought to cause multi-second gaps in a user's
ESP32 firmware. The firmware does not wait on IRQ (it reads GPIO 16 once per
UI iteration at main.c:239 for a status log line), and a paired run of develop
825f9a2c against the worker change d60e4266 on the same box showed the same
gap shape. The gaps were the firmware's own loop.

The tab twin `VirtualPn532` (Pn532Part.ts) now has `intPad()` and
`onIntChange`, and `hostPn532Irq` puts the pad on the board pin the IRQ wire
reaches (through the pin net, as hostMpu6050Int does for the MPU, minus its
wake timer). It is not used when the QEMU worker owns the pad (`part.remote`).

The twin is DELIBERATELY PARALLEL to the worker's `Pn532Slave`
(backend/app/services/esp32_i2c_slaves.py). Same levels (low while a frame is
pending, high otherwise, high on the host's read of the frame). Change points:
frame pushed, frame shifted by the host's read, host ACK abort, host NACK
resend; the tab adds a fifth, boardReset, which the worker does not have.
Edit one twin, edit the other.

## What is and is not proven

- Tests are unit level on the bus (frontend/src/__tests__/pn532-irq-pad.test.ts):
  the twin's pad sequence and the level that reaches a PinManager-backed pin.
  There is no real AVR sketch with an IRQ wait: that fixture would need
  arduino-cli and the Adafruit library.
- MEASURED (guest time, AVRSimulator, the existing fixture
  fixtures/avr-adafruit-pn532 = Adafruit_PN532 1.3.4 on an Uno, IRQ on pin 2),
  three runs with a tag on the air: IRQ unwired/floating (reads low), IRQ line
  held high by the board with nobody driving it, and IRQ driven by the new pad
  (PIND bit 2 confirmed reading 0, 1, 1). In all three the firmware prints
  FW at 25 ms, READY at 32 ms, UID at 38 ms, WRITE at 65 ms, PAGE4 at 66 ms of
  guest time. So this library in I2C mode does not wait on the IRQ line
  (it polls the status byte), and driving the line does not move its timing.
- NOT measured: any sketch that stalls on a missing IRQ the way the TOOTA
  ESP32 firmware was thought to stall. None is known; the one firmware examined
  reads the line for a log only. An AVR port of a real IRQ wait is the only
  thing that would exercise this pad, and until one is built the pad is there
  for fidelity, not for a known failure.
- Same silicon difference as the worker: ACK and response are both pending, so
  the line stays low across the ACK read.

# PN532 IRQ in the tab (AVR and the other tab-run boards)

Summary: this makes the tab match the worker. It is NOT shown to fix an AVR
stall: Adafruit_PN532 1.3.4 in I2C mode polls the status byte and does not wait
on IRQ, and its timing did not move when IRQ was driven (25/32/38/65/66 ms of
guest time to FW/READY/UID/WRITE/PAGE4 in all three runs below).

Branch feat/pn532-irq-tab. The tab twin `VirtualPn532` (Pn532Part.ts) now has
`intPad()` and `onIntChange`, and `hostPn532Irq` puts the pad on the board pin
the IRQ wire reaches (through the pin net, as hostMpu6050Int does for the MPU,
minus its wake timer). It is not used when the QEMU worker owns the pad
(`part.remote`).

The twin is DELIBERATELY PARALLEL to the worker's `Pn532Slave`
(backend/app/services/esp32_i2c_slaves.py). Same levels (low while a frame is
pending, high otherwise, high on the host's read of the frame). Change points:
frame pushed, frame shifted by the host's read, host ACK abort, host NACK
resend; the tab adds a fifth, boardReset, which the worker does not have.
Edit one twin, edit the other.

## What is and is not proven

- Tests are unit level on the bus (frontend/src/__tests__/pn532-irq-pad.test.ts):
  the twin's pad sequence and the level that reaches a PinManager-backed pin.
  There is no real AVR sketch with a IRQ wait: that fixture would need
  arduino-cli and the Adafruit library.
- MEASURED (guest time, AVRSimulator, the existing fixture
  fixtures/avr-adafruit-pn532 = Adafruit_PN532 1.3.4 on an Uno, IRQ on pin 2),
  three runs with a tag on the air: IRQ unwired/floating (reads low), IRQ line
  held high by the board with nobody driving it, and IRQ driven by the new pad
  (PIND bit 2 confirmed reading 0, 1, 1). In all three the firmware prints
  FW at 25 ms, READY at 32 ms, UID at 38 ms, WRITE at 65 ms, PAGE4 at 66 ms of
  guest time. So this library in I2C mode does not wait on the IRQ line
  (it polls the status byte), and this change does not move its timing at all.
- NOT measured: whether any AVR sketch stalls on a missing IRQ the way the
  TOOTA ESP32 firmware did. The one fixture available does not. The TOOTA
  firmware waits on IRQ by some other route; an AVR port of that wait style
  is the only thing that would show the stall here. Until one is built, this
  branch makes the tab match the worker; it is not shown to fix an AVR stall.
- Same silicon difference as the worker: ACK and response are both pending, so
  the line stays low across the ACK read.

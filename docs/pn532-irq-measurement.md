# PN532 IRQ: the pad the datasheet specifies

Change: the PN532 model now drives the IRQ line the module's datasheet
specifies (UM0701-02 §6.2.4, "data ready"). Both halves of the model do it, in
one change: the QEMU worker's `Pn532Slave`
(backend/app/services/esp32_i2c_slaves.py), which is handed the pin as
`irq_pin` in the part's record, and the tab twin `VirtualPn532`
(frontend/src/simulation/parts/Pn532Part.ts), through `hostPn532Irq`. The pad
is low while a frame is pending for the host and high otherwise, and the
host's read of the frame is what sends it high again; no timer moves it.

Idle level: driven high, not released. A sketch that sets the pin to a plain
INPUT (Adafruit's library does) has no pull-up of its own, and a released pad
has no level.

This is a fidelity fix. It is not a stall fix, and it did not make any firmware
run faster.

## The premise, and how it settled

The two branches behind this change were built when the IRQ model was thought
to cause multi-second gaps in a user's TOOTA ESP32-S3 firmware. That was
wrong, and it was measured rather than argued:

- The firmware does not wait on IRQ. GPIO 16 is read once per UI iteration at
  main.c:239 for a status log line and gates nothing. The waits are the
  firmware's own poll loops.
- A paired run on the same box, develop 825f9a2c against d60e4266 (this worker
  change), showed no difference between the two: the same gap shape. The cause
  of the gaps is `buf_stats` in the firmware's own loop.

So the gaps in the next section are what they were before this change and what
they are after it. Nothing here is a timing result for this change.

## The gaps, unchanged by this change

Measured by the previous agent on the TOOTA project, esp32-s3 worker, GPIO 16
on IRQ, before any IRQ model existed: each PN532 transaction took 0.1 to
11.5 ms, but the gaps between consecutive PN532 writes were 776 ms, 3087 ms
and 12316 ms, and the firmware's own loop took about 10 s on the first pass
and 1.2 to 1.5 s at record and play start. Those numbers belong to the
firmware's loop. Driving the IRQ line leaves them as they are.

## The AVR measurement: the library never waited on the line

Adafruit_PN532 1.3.4 in I2C mode does not wait on IRQ at all; it polls the
status byte. Measured on AVRSimulator with the fixture
fixtures/avr-adafruit-pn532 (IRQ on pin 2, tag on the air), three ways: IRQ
floating (reads 0), IRQ held high by the board with nobody driving it, and IRQ
driven by the tab twin's new pad (PIND bit 2 confirmed reading 0, 1, 1). In
all three runs the sketch printed FW at 25 ms, READY at 32 ms, UID at 38 ms,
WRITE at 65 ms and PAGE4 at 66 ms of guest time. Driving the line moved
nothing, because that library never looked at it.

## Known difference from silicon

The model computes the ACK and the response at write time, so both are pending
at once and IRQ stays low across the ACK read. Real silicon drops IRQ for the
ACK, raises it when the ACK is read, then drops it again when the response is
ready. A firmware that polls the IRQ level is fine. A firmware that arms a
falling-edge interrupt only after the ACK read would wait forever here.

## What is not proven

No sketch is known that waits on the PN532 IRQ line, so no user-visible
behaviour is known to depend on this pad. The tests are unit level, on the bus
and on the pin net; there is no real sketch with an IRQ wait, because that
fixture would need arduino-cli and the Adafruit library. The tab's half of the
model, and the rule that the two halves are edited together, is in
docs/pn532-irq-tab.md.

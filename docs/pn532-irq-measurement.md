# PN532 IRQ: what the TOOTA measurement must show

Change: the QEMU worker's `Pn532Slave` (backend/app/services/esp32_i2c_slaves.py)
now drives the IRQ pad the part's record names (`irq_pin`, sent by
frontend/src/simulation/parts/Pn532Part.ts from the wire on the IRQ pin).
The pad is low while a frame is pending and high otherwise. The host's read
of the frame (a read of more than the status byte, then STOP) is what sends it
high again; no timer does.

Before the change (measured by the previous agent, esp32-s3 worker, TOOTA
project, GPIO 16 on IRQ): each PN532 transaction took 0.1 to 11.5 ms, but the
gaps between consecutive PN532 writes were 776 ms, 3087 ms and 12316 ms, and
the firmware's own loop took about 10 s on the first pass and 1.2 to 1.5 s at
record and play start. The firmware waited for an IRQ edge that never came,
timed out, then read the tag anyway.

NOT MEASURED YET. The run on the TOOTA project with this branch must show:

1. Gaps between consecutive PN532 writes in milliseconds, not seconds
   (same per-transaction log as the "before" numbers).
2. The firmware's loop "pre" at about 60 to 80 ms steady, and the first
   iteration well under 10 s.
3. The tag is still read and the same results come out (IRQ is only the
   readiness signal; the frames are unchanged).

If the numbers differ, report the measured ones. The 60 to 80 ms figure is a
target taken from the firmware's other timings, not a result.

Idle level: driven high, not released. A sketch that sets the pin to a plain
INPUT (Adafruit's library) has no pull-up, and a released pad has no level.

## Known difference from silicon (reviewer's caveat)

The model computes the ACK and the response at write time, so both are pending
at once and IRQ stays low across the ACK read. Real silicon drops IRQ for the
ACK, raises it when the ACK is read, then drops it again when the response is
ready. A firmware that polls the IRQ level is fine. A firmware that arms a
falling-edge interrupt only after the ACK read would wait forever here.

So the measurement must also record which wait style the firmware uses (level
poll on IRQ, edge interrupt, or status-byte polling). If the stall survives
this change, that is the first place to look.

## Open premise: is IRQ the wait TOOTA does?

That the TOOTA firmware blocks on the IRQ line (GPIO 16) is a hypothesis fitted
to the gaps, not yet shown from its source. Evidence against assuming it:
Adafruit_PN532 1.3.4 in I2C mode does not wait on IRQ at all, it polls the
status byte. Measured on AVRSimulator with the fixture
fixtures/avr-adafruit-pn532 (IRQ on pin 2, tag on the air), three ways: IRQ
floating (reads 0), IRQ held high by the board, IRQ driven by the tab twin's
new pad. First prints at 25 ms (FW), 32 (READY), 38 (UID), 65 (WRITE), 66
(PAGE4) of guest time in all three. IRQ made no difference to that library.

So before this branch is merged, the firmware's wait path must be read (file
and line: does it read GPIO 16, level or edge, which library, what starts the
wait). If the firmware polls status, the 3 to 12 s gaps have another cause and
the measurement here will show the gaps unchanged.

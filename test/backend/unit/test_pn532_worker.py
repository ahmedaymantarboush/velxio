"""
test_pn532_worker.py: the PN532 IRQ pad a QEMU worker drives.

The model is held to the bus vectors in test_i2c_slaves.py (TestPn532Slave).
This file is about what only the worker does with it, on the rig of the
board-buses suite (esp32_worker.py running unmodified, libqemu replaced at the
ctypes boundary, the guest played by calling the worker's own callbacks):

  - a record that names `irq_pin` gets that pad driven: high (let go to the
    board's pull) while no frame is pending, low while one is, high again once
    the host has read it;
  - the pad is low only while there is a frame to read, and it is let go by
    the host's read and not by a timer;
  - a record with no `irq_pin` drives no pad.
"""
from __future__ import annotations

import time

import pytest

try:
    from .test_board_buses_repro_worker import (  # noqa: F401  (worker fixture)
        I2C_FINISH,
        I2C_READ,
        I2C_START_RECV,
        I2C_START_SEND,
        I2C_WRITE,
        worker,
    )
except pytest.skip.Exception as _no_rig:
    _RIG_MISSING = str(_no_rig)
    I2C_START_RECV, I2C_START_SEND, I2C_FINISH, I2C_WRITE, I2C_READ = 0x00, 0x01, 0x03, 0x05, 0x06

    @pytest.fixture
    def worker():
        pytest.skip(_RIG_MISSING)

ADDR = 0x24
PIN = 200 + ADDR
IRQ_GPIO = 16


def record(**values) -> dict:
    return {'sensor_type': 'pn532', 'pin': PIN, 'addr': ADDR, 'owner': 'nfc1',
            'cards': [], **values}


def frame(tfi: int, data) -> list:
    body = [tfi] + list(data)
    return ([0x00, 0x00, 0xFF, len(body), (0x100 - len(body)) & 0xFF] + body
            + [(0x100 - (sum(body) & 0xFF)) & 0xFF, 0x00])


def write(w, data) -> None:
    w.i2c(0, ADDR, [I2C_START_SEND, *[I2C_WRITE | (b << 8) for b in data], I2C_FINISH])


def read(w, n: int) -> list:
    ret = w.i2c(0, ADDR, [I2C_START_RECV, *[I2C_READ] * n, I2C_FINISH])
    return [v & 0xFF for v in ret[1:1 + n]]


def pad(w) -> int:
    """The level the worker last put on the IRQ pad's pin (None: never)."""
    calls = w.guest('calls')['calls']
    levels = [c[2] for c in calls if c[:2] == ['set_pin', IRQ_GPIO + 1]]
    return levels[-1] if levels else None


def wait_pad(w, want, timeout: float = 3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if pad(w) == want:
            return want
        time.sleep(0.01)
    return pad(w)


class TestIrqPad:

    def test_irq_is_high_with_no_frame_low_with_one_and_high_after_the_read(self, worker):
        w = worker(sensors=[record(irq_pin=IRQ_GPIO)])
        assert wait_pad(w, 1) == 1, 'nothing pending: the line is high'
        write(w, frame(0xD4, [0x02]))                 # GetFirmwareVersion
        assert wait_pad(w, 0) == 0, 'a frame is waiting: the line is low'
        assert read(w, 7)[0] == 0x01                   # status byte and the ACK
        assert pad(w) == 0, 'the response is still waiting'
        assert read(w, 13)[0] == 0x01                  # status byte and the response
        assert wait_pad(w, 1) == 1, 'read: the line is high again'

    def test_irq_stays_low_for_a_firmware_that_never_reads(self, worker):
        w = worker(sensors=[record(irq_pin=IRQ_GPIO)])
        write(w, frame(0xD4, [0x02]))
        assert wait_pad(w, 0) == 0
        time.sleep(0.5)                                # no timer lets it go
        assert pad(w) == 0
        assert read(w, 1) == [0x01]                    # a status-only poll keeps it
        assert pad(w) == 0

    def test_no_pad_is_driven_when_irq_is_not_wired(self, worker):
        w = worker(sensors=[record()])
        write(w, frame(0xD4, [0x02]))
        read(w, 7)
        time.sleep(0.2)
        calls = w.guest('calls')['calls']
        assert [c for c in calls if c[0] == 'set_pin' and c[1] < 100] == []

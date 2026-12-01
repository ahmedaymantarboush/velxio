"""
test_ov3660_worker.py: the OV3660 SCCB twin a QEMU worker hosts
(backend/app/services/esp32_ov3660.py), on the rig of the board-buses suite
(esp32_worker.py running unmodified, libqemu replaced at the ctypes boundary,
the guest played by the worker's own callbacks).

Required three: the guest reads the OV3660 ID through a 16-bit register address
(the part answering esp32-camera's sensor_probe), a negative control (a write to
the read-only ID registers, and a soft reset that clears a programmed size), and
the unwired case (no record, so nothing answers 0x3C). The register map is also
held to the TypeScript model, which is the same part in the tab.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent.parent.parent
sys.path.insert(0, str(ROOT / 'backend'))
import app.services.esp32_ov3660 as twin  # noqa: E402

try:
    from .test_board_buses_repro_worker import (  # noqa: F401  (worker fixture)
        I2C_FINISH, I2C_READ, I2C_START_RECV, I2C_START_SEND, I2C_WRITE, worker,
    )
except pytest.skip.Exception as _no_rig:
    _RIG_MISSING = str(_no_rig)
    I2C_START_RECV, I2C_START_SEND, I2C_FINISH, I2C_WRITE, I2C_READ = 0x00, 0x01, 0x03, 0x05, 0x06

    @pytest.fixture
    def worker():
        pytest.skip(_RIG_MISSING)

ADDR = 0x3C
BUS = 1  # the ESP32-S3-CAM's SCCB sits on the S3's I2C port 1
PIN = 900001


def record(**extra) -> dict:
    return {'sensor_type': 'ov3660', 'pin': PIN, 'addr': ADDR, 'bus': BUS,
            'owner': 'builtin-camera', **extra}


def sccb_write(w, reg: int, value: int):
    """SCCB_Write16: [addr_hi, addr_lo, value] in one write phase."""
    return w.i2c(BUS, ADDR, [I2C_START_SEND, I2C_WRITE | (((reg >> 8) & 0xFF) << 8),
                             I2C_WRITE | ((reg & 0xFF) << 8), I2C_WRITE | (value << 8), I2C_FINISH])


def sccb_read(w, reg: int) -> int:
    """SCCB_Read16: address phase, STOP, then a separate read phase."""
    w.i2c(BUS, ADDR, [I2C_START_SEND, I2C_WRITE | (((reg >> 8) & 0xFF) << 8),
                      I2C_WRITE | ((reg & 0xFF) << 8), I2C_FINISH])
    ret = w.i2c(BUS, ADDR, [I2C_START_RECV, I2C_READ, I2C_FINISH])
    return ret[1]


class TestOnTheWorkerRig:
    def test_real_bring_up_reads_the_ov3660_id(self, worker):
        w = worker(sensors=[record()])
        assert [sccb_read(w, 0x300A), sccb_read(w, 0x300B)] == [0x36, 0x60]

    def test_a_part_attached_while_running_answers(self, worker):
        w = worker()
        w.send({'cmd': 'sensor_attach', **record()})
        w.sync()
        assert sccb_read(w, 0x300A) == 0x36

    def test_framesize_registers_round_trip_and_srst_clears_them(self, worker):
        w = worker(sensors=[record()])
        # VGA 640x480 through X_OUTPUT_SIZE, as set_framesize writes it.
        for reg, value in ((0x3808, 0x02), (0x3809, 0x80), (0x380A, 0x01), (0x380B, 0xE0)):
            sccb_write(w, reg, value)
        assert [sccb_read(w, r) for r in (0x3808, 0x3809, 0x380A, 0x380B)] == [0x02, 0x80, 0x01, 0xE0]
        sccb_write(w, 0x3008, 0x82)  # SYSTEM_CTROL0 software reset
        assert [sccb_read(w, r) for r in (0x3808, 0x380A, 0x3008)] == [0x00, 0x00, 0x00]
        assert [sccb_read(w, 0x300A), sccb_read(w, 0x300B)] == [0x36, 0x60]

    def test_negative_control_the_id_is_read_only(self, worker):
        w = worker(sensors=[record()])
        sccb_write(w, 0x300A, 0x55)
        sccb_write(w, 0x300B, 0x55)
        assert [sccb_read(w, 0x300A), sccb_read(w, 0x300B)] == [0x36, 0x60]

    def test_unwired_nothing_registered_nothing_answers(self, worker):
        w = worker()
        ret = w.i2c(BUS, ADDR, [I2C_START_SEND])
        assert ret[0] != 0, 'no record, so the address is NACKed'

    def test_update_hardware_reset(self, worker):
        w = worker(sensors=[record()])
        sccb_write(w, 0x3809, 0x80)
        w.send({'cmd': 'sensor_update', 'pin': PIN, 'hardwareReset': True})
        w.sync()
        assert sccb_read(w, 0x3809) == 0x00


class TestTwinMatchesTheTabModel:
    TS = (ROOT / 'frontend/src/simulation/ov3660/Ov3660Model.ts').read_text()

    def test_register_map(self):
        """Every register constant is the same number in the tab model."""
        pairs = dict(re.findall(r'export const (REG_[A-Z0-9_]+) = (0x[0-9a-f]+);', self.TS))
        assert pairs, 'the TypeScript model has no REG_ constants'
        for name, value in pairs.items():
            assert getattr(twin, name) == int(value, 16), name

    def test_identity(self):
        assert (twin.PID_HIGH, twin.PID_LOW) == (0x36, 0x60)
        assert 'PID_HIGH = 0x36' in self.TS and 'PID_LOW = 0x60' in self.TS

    def test_address(self):
        assert twin.OV3660_ADDRESS == 0x3C
        assert 'OV3660_ADDRESS = 0x3c' in self.TS

    def test_decode_matches_the_tab_model(self):
        s = twin.Ov3660Slave()
        s._store(0x3808, 0x08)
        s._store(0x3809, 0x00)
        s._store(0x380A, 0x06)
        s._store(0x380B, 0x00)
        assert (s.output_width, s.output_height) == (2048, 1536)
        s._store(0x4300, 0x61)
        assert s.output_format == 'rgb565'
        s._store(0x3002, 0x00)
        s._store(0x3006, 0xFF)
        s._store(0x4407, 0x0C)
        assert (s.jpeg, s.jpeg_quality) == (True, 0x0C)

"""
test_ov2640_worker.py: the OV2640 SCCB twin a QEMU worker hosts
(backend/app/services/esp32_ov2640.py), on the rig of the board-buses suite
(esp32_worker.py running unmodified, libqemu replaced at the ctypes boundary,
the guest played by the worker's own callbacks).

Required three: the guest reads the datasheet ID (the part answering a real
SCCB bring-up), a negative control (the other PIDL revision, a write to a
read-only ID register), and the unwired case (no record, so nothing answers
the address). The default tables are also held to the TypeScript model.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent.parent.parent
sys.path.insert(0, str(ROOT / 'backend'))
from app.services.esp32_ov2640 import (  # noqa: E402
    DSP_DEFAULTS, SENSOR_DEFAULTS, Ov2640Slave,
)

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

ADDR = 0x30
PIN = 200 + ADDR


def record(**extra) -> dict:
    return {'sensor_type': 'ov2640', 'pin': PIN, 'addr': ADDR, 'owner': 'cam1', **extra}


def sccb_write(w, reg: int, value: int):
    return w.i2c(0, ADDR, [I2C_START_SEND, I2C_WRITE | (reg << 8), I2C_WRITE | (value << 8), I2C_FINISH])


def sccb_read(w, reg: int) -> int:
    """SCCB read: write the register, STOP, then a separate read phase."""
    w.i2c(0, ADDR, [I2C_START_SEND, I2C_WRITE | (reg << 8), I2C_FINISH])
    ret = w.i2c(0, ADDR, [I2C_START_RECV, I2C_READ, I2C_FINISH])
    return ret[1]


class TestOnTheWorkerRig:
    def test_real_bring_up_reads_the_datasheet_id(self, worker):
        w = worker(sensors=[record()])
        sccb_write(w, 0xFF, 0x01)
        assert [sccb_read(w, r) for r in (0x0A, 0x0B, 0x1C, 0x1D)] == [0x26, 0x42, 0x7F, 0xA2]

    def test_a_part_attached_while_running_answers(self, worker):
        w = worker()
        w.send({'cmd': 'sensor_attach', **record()})
        w.sync()
        sccb_write(w, 0xFF, 0x01)
        assert sccb_read(w, 0x0A) == 0x26

    def test_banks_and_soft_reset(self, worker):
        w = worker(sensors=[record()])
        sccb_write(w, 0xFF, 0x01)
        sccb_write(w, 0x11, 0x05)
        assert sccb_read(w, 0x11) == 0x05
        sccb_write(w, 0xFF, 0x00)
        assert sccb_read(w, 0x11) == 0x00
        assert sccb_read(w, 0x5A) == 0x58
        sccb_write(w, 0xFF, 0x01)
        sccb_write(w, 0x12, 0x80)
        assert (sccb_read(w, 0x12), sccb_read(w, 0x11)) == (0x00, 0x00)

    def test_negative_control_other_revision_and_read_only_id(self, worker):
        w = worker(sensors=[record(pidLow=0x41)])
        sccb_write(w, 0xFF, 0x01)
        sccb_write(w, 0x0A, 0x55)
        assert (sccb_read(w, 0x0A), sccb_read(w, 0x0B)) == (0x26, 0x41)

    def test_unwired_nothing_registered_nothing_answers(self, worker):
        w = worker()
        ret = w.i2c(0, ADDR, [I2C_START_SEND])
        assert ret[0] != 0, 'no record, so the address is NACKed'

    def test_update_hardware_reset(self, worker):
        w = worker(sensors=[record()])
        sccb_write(w, 0xFF, 0x01)
        sccb_write(w, 0x11, 0x07)
        w.send({'cmd': 'sensor_update', 'pin': PIN, 'hardwareReset': True})
        w.sync()
        assert sccb_read(w, 0x11) == 0x00


class TestTwinMatchesTheTabModel:
    TS = (ROOT / 'frontend/src/simulation/ov2640/Ov2640Model.ts').read_text()

    def _table(self, name: str) -> dict:
        body = re.search(name + r': Record<number, number> = \{(.*?)\n\};', self.TS, re.S).group(1)
        return {int(a, 16): int(b, 16) for a, b in re.findall(r'0x([0-9a-f]{2}): 0x([0-9a-f]{2})', body)}

    def test_dsp_defaults(self):
        assert DSP_DEFAULTS == self._table('DSP_DEFAULTS')

    def test_sensor_defaults(self):
        assert SENSOR_DEFAULTS == self._table('SENSOR_DEFAULTS')

    def test_bank_select_reads_back_and_defaults_to_sensor_bank(self):
        s = Ov2640Slave()
        assert s.peek(1, 0xFF) == 0x7F and s.bank == 1

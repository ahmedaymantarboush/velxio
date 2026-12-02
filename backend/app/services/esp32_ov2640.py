"""
esp32_ov2640.py - the QEMU worker's copy of the OV2640 SCCB control port.

Twin of frontend/src/simulation/ov2640/Ov2640Model.ts (same datasheet tables,
same behaviour; test/backend/test_esp32_ov2640.py holds the default tables
to the TypeScript model). The worker answers the guest's I2C events
synchronously (hw/i2c/picsimlab_i2c.c), so the register file has to live
beside QEMU, as for the BMP280 and MPU-6050 twins.

Scope: SCCB only (address 0x30, ID 0x60/0x61). The DVP pixel port is the QEMU
camera peripheral's, not this module's: the plain ESP32 machine has an I2S0
camera behind velxio_push_camera_frame, the ESP32-S3 machine has no LCD_CAM
model (see docs/ov2640-s3-lcd-cam-spec.md).

Event protocol: see esp32_i2c_slaves.py (START_RECV 0, START_SEND 1,
FINISH 3, WRITE 5 with the byte in bits 15:8, READ 6 returns the byte).
"""
import threading as _threading

I2C_START_RECV = 0x00
I2C_START_SEND = 0x01
I2C_FINISH = 0x03
I2C_WRITE = 0x05
I2C_READ = 0x06

OV2640_ADDRESS = 0x30
BANK_SEL = 0xFF
REG_COM7 = 0x12
SENSOR_READ_ONLY = (0x0A, 0x0B, 0x1C, 0x1D)

# Table 12 (DSP bank, BANK_SEL = 0).
DSP_DEFAULTS = {
    0x05: 0x01, 0x44: 0x0c, 0x50: 0x00, 0x51: 0x40, 0x52: 0xf0, 0x53: 0x00,
    0x54: 0x00, 0x55: 0x08, 0x56: 0x00, 0x57: 0x00, 0x5a: 0x58, 0x5b: 0x48,
    0x5c: 0x00, 0x7c: 0x00, 0x7d: 0x00, 0x86: 0x0d, 0x87: 0x50, 0x8c: 0x00,
    0xc0: 0x80, 0xc1: 0x60, 0xc2: 0x0c, 0xc3: 0xff, 0xd3: 0x82, 0xda: 0x00,
    0xe0: 0x04, 0xf0: 0x04, 0xf8: 0x01, 0xfc: 0x80, 0xfd: 0x00, 0xfe: 0x00,
}

# Table 13 (sensor bank, BANK_SEL = 1); per-resolution defaults at UXGA.
SENSOR_DEFAULTS = {
    0x00: 0x00, 0x03: 0x0f, 0x04: 0x20, 0x08: 0x40, 0x09: 0x00, 0x0c: 0x38,
    0x0d: 0x07, 0x10: 0x33, 0x11: 0x00, 0x12: 0x00, 0x13: 0xc7, 0x14: 0x50,
    0x15: 0x00, 0x17: 0x11, 0x18: 0x75, 0x19: 0x01, 0x1a: 0x97, 0x24: 0x78,
    0x25: 0x68, 0x26: 0xd4, 0x2a: 0x00, 0x2b: 0x00, 0x2d: 0x00, 0x2e: 0x00,
    0x2f: 0x00, 0x30: 0x08, 0x31: 0x30, 0x32: 0x36, 0x34: 0x20, 0x45: 0x00,
    0x46: 0x00, 0x47: 0x00, 0x48: 0x00, 0x49: 0x00, 0x4b: 0x20, 0x4e: 0x00,
    0x4f: 0xca, 0x50: 0xa8, 0x5d: 0x00, 0x5e: 0x00, 0x5f: 0x00, 0x60: 0x00,
    0x61: 0x80, 0x62: 0x90,
}


class Ov2640Slave:
    def __init__(self, addr=OV2640_ADDRESS, pid_low=0x42):
        self.addr = addr & 0x7F
        self.pid_low = pid_low & 0xFF
        self._lock = _threading.Lock()
        self.dsp = bytearray(256)
        self.sensor = bytearray(256)
        self.bank_sel = 0x7F
        self.pointer = 0
        self.expect_pointer = True
        self.resets = 0
        self._reset_registers()

    def _reset_registers(self):
        self.dsp[:] = bytes(256)
        self.sensor[:] = bytes(256)
        for r, v in DSP_DEFAULTS.items():
            self.dsp[r] = v
        for r, v in SENSOR_DEFAULTS.items():
            self.sensor[r] = v
        self.sensor[0x0A] = 0x26
        self.sensor[0x0B] = self.pid_low
        self.sensor[0x1C] = 0x7F
        self.sensor[0x1D] = 0xA2
        self.bank_sel = 0x7F

    @property
    def bank(self):
        return self.bank_sel & 1

    def peek(self, bank, reg):
        if reg == BANK_SEL:
            return self.bank_sel
        return (self.sensor if bank else self.dsp)[reg & 0xFF]

    def _store(self, reg, value):
        if reg == BANK_SEL:
            self.bank_sel = value
            return
        if self.bank == 1:
            if reg in SENSOR_READ_ONLY:
                return
            if reg == REG_COM7 and value & 0x80:
                self._reset_registers()
                self.resets += 1
                return
            self.sensor[reg] = value
        else:
            self.dsp[reg] = value

    def hardware_reset(self):
        with self._lock:
            self._reset_registers()
            self.expect_pointer = True
            self.resets += 1

    def update(self, /, **record):
        """Live values from the tab: a RESETB pulse is the only one."""
        if record.get('hardwareReset'):
            self.hardware_reset()

    # Set by the worker: called once, the first time the guest addresses this
    # sensor over SCCB. That is the camera driver probing it, i.e. esp_camera
    # init, and it is what starts the host webcam (never the run itself).
    on_first_access = None

    def handle_event(self, event):
        cb = self.on_first_access
        if cb is not None:
            self.on_first_access = None
            try:
                cb()
            except Exception:
                pass
        op = event & 0xFF
        data = (event >> 8) & 0xFF
        with self._lock:
            if op in (I2C_START_RECV, I2C_START_SEND):
                self.expect_pointer = True
                return 0
            if op == I2C_WRITE:
                if self.expect_pointer:
                    self.pointer = data
                    self.expect_pointer = False
                else:
                    self._store(self.pointer, data)
                return 0
            if op == I2C_READ:
                return self.peek(self.bank, self.pointer)
            if op == I2C_FINISH:
                self.expect_pointer = True
            return 0


def ov2640_slave(record):
    """The worker's copy of an OV2640, from the part's record."""
    return Ov2640Slave(int(record.get('addr', OV2640_ADDRESS)),
                       int(record.get('pidLow', 0x42)))

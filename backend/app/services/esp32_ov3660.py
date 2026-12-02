"""
esp32_ov3660.py - the QEMU worker's copy of the OV3660 SCCB control port.

Twin of frontend/src/simulation/ov3660/Ov3660Model.ts (same register map, same
behaviour; test/backend/unit/test_ov3660_worker.py holds the two together). The
worker answers the guest's I2C events synchronously (hw/i2c/picsimlab_i2c.c), so
the register file has to live beside QEMU, as for the OV2640, BMP280 and MPU-6050
twins.

Scope: SCCB only (address 0x3C, ID 0x78/0x79). The DVP pixel port is the QEMU
camera peripheral's, not this module's: on the ESP32-S3 machine the LCD_CAM
device pushes whatever JPEG the tab sends through velxio_push_camera_frame.

Register map: esp32-camera's sensors/private_include/ov3660_regs.h. OmniVision
keeps the OV3660 datasheet under NDA, so - unlike the OV2640 twin - there is no
register list with power-on defaults to copy: every register powers on at 0x00
except the read-only ID, and the driver's own init table programs the rest.

Access protocol: an OV3660 register address is 16 bits, so a write phase is
[addr_hi, addr_lo, value] and a read phase is [addr_hi, addr_lo] followed by the
read (SCCB_Write16 / SCCB_Read16 in the driver's sccb.c). Event protocol: see
esp32_i2c_slaves.py (START_RECV 0, START_SEND 1, FINISH 3, WRITE 5 with the byte
in bits 15:8, READ 6 returns the byte).
"""
import threading as _threading

I2C_START_RECV = 0x00
I2C_START_SEND = 0x01
I2C_FINISH = 0x03
I2C_WRITE = 0x05
I2C_READ = 0x06

OV3660_ADDRESS = 0x3C

REG_SYSTEM_CTROL0 = 0x3008          # Bit[7]: software reset
REG_JPEG_SETUP_A = 0x3002           # written only by the driver's JPEG table
REG_JPEG_SETUP_B = 0x3006           # written only by the driver's JPEG table
REG_PIDH = 0x300A
REG_PIDL = 0x300B
REG_X_OUTPUT_SIZE_H = 0x3808        # Bit[3:0]: width[11:8]
REG_X_OUTPUT_SIZE_L = 0x3809
REG_Y_OUTPUT_SIZE_H = 0x380A        # Bit[2:0]: height[10:8]
REG_Y_OUTPUT_SIZE_L = 0x380B
REG_TIMING_TC_REG20 = 0x3820        # Bit[2:1]: vertical flip
REG_TIMING_TC_REG21 = 0x3821        # Bit[2:1]: horizontal mirror
REG_FORMAT_CTRL00 = 0x4300          # DVP output format
REG_COMPRESSION_CTRL07 = 0x4407     # Bit[5:0]: JPEG quality
REG_ISP_CONTROL_01 = 0x5001         # Bit[5]: scale enable
REG_FORMAT_CTRL = 0x501F            # Bit[2:0]: format select
REG_PRE_ISP_TEST_SETTING_1 = 0x503D  # Bit[7]: test pattern

PID_HIGH = 0x36
PID_LOW = 0x60

READ_ONLY = (REG_PIDH, REG_PIDL)

# The values the driver's format tables write to FORMAT_CTRL00 (0x4300).
FORMATS = {0x30: 'yuv422', 0x10: 'y8', 0x61: 'rgb565', 0x00: 'raw'}


class Ov3660Slave:
    def __init__(self, addr=OV3660_ADDRESS):
        self.addr = addr & 0x7F
        self._lock = _threading.Lock()
        self.regs = bytearray(0x10000)
        self.pointer = 0
        self.addr_bytes = 0
        self.read_pointer = 0
        self.resets = 0
        self._reset_registers()

    def _reset_registers(self):
        self.regs[:] = bytes(0x10000)
        self.regs[REG_PIDH] = PID_HIGH
        self.regs[REG_PIDL] = PID_LOW
        self.pointer = 0
        self.addr_bytes = 0
        self.read_pointer = 0

    def peek(self, reg):
        return self.regs[reg & 0xFFFF]

    def _store(self, reg, value):
        if reg in READ_ONLY:
            return
        if reg == REG_SYSTEM_CTROL0 and value & 0x80:
            self._reset_registers()
            self.resets += 1
            return
        self.regs[reg] = value

    def hardware_reset(self):
        with self._lock:
            self._reset_registers()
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
            if op == I2C_START_SEND:
                self.addr_bytes = 0
                return 0
            if op == I2C_START_RECV:
                self.read_pointer = self.pointer
                return 0
            if op == I2C_WRITE:
                if self.addr_bytes == 0:
                    self.pointer = (data << 8) & 0xFFFF
                    self.addr_bytes = 1
                elif self.addr_bytes == 1:
                    self.pointer = (self.pointer & 0xFF00) | data
                    self.addr_bytes = 2
                else:
                    self._store(self.pointer, data)
                    self.pointer = (self.pointer + 1) & 0xFFFF
                return 0
            if op == I2C_READ:
                value = self.regs[self.read_pointer]
                self.read_pointer = (self.read_pointer + 1) & 0xFFFF
                return value
            if op == I2C_FINISH:
                self.addr_bytes = 0
            return 0

    # ── What a driver programmed, decoded (the tab model's getters) ──────

    @property
    def output_width(self):
        return ((self.regs[REG_X_OUTPUT_SIZE_H] & 0x0F) << 8) | self.regs[REG_X_OUTPUT_SIZE_L]

    @property
    def output_height(self):
        return ((self.regs[REG_Y_OUTPUT_SIZE_H] & 0x07) << 8) | self.regs[REG_Y_OUTPUT_SIZE_L]

    @property
    def output_format(self):
        return FORMATS.get(self.regs[REG_FORMAT_CTRL00], 'raw')

    @property
    def jpeg(self):
        return self.regs[REG_JPEG_SETUP_A] == 0x00 and self.regs[REG_JPEG_SETUP_B] == 0xFF

    @property
    def jpeg_quality(self):
        return self.regs[REG_COMPRESSION_CTRL07] & 0x3F


def ov3660_slave(record):
    """The worker's copy of an OV3660, from the board's or the part's record."""
    return Ov3660Slave(int(record.get('addr', OV3660_ADDRESS)))

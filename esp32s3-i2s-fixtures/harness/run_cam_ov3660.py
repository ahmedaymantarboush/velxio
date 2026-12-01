"""Run cam_ov3660 on libqemu-xtensa with the OV3660 twin and a pushed JPEG.

    LD_LIBRARY_PATH=<libfdt/libslirp> python3 harness/run_cam_ov3660.py \
        cam_ov3660/build/cam_ov3660.bin 40 [jpeg]

The SCCB slave is the shipping model (backend/app/services/esp32_ov3660.py), so
what the guest talks to here is what the worker hosts in the app: 16-bit register
addresses at 0x3C on I2C port 1. The frame path is the app's: a JPEG pushed
through velxio_push_camera_frame, which the LCD_CAM device hands to the guest.

Needs libqemu-xtensa.so (the patched build) and the esp32s3 ROM in the working
directory, plus libfdt.so.1 / libslirp.so.0 on LD_LIBRARY_PATH.
"""
import ctypes, os, re, sys, threading, time
from pathlib import Path

fw = sys.argv[1]
secs = float(sys.argv[2])
jpeg_path = sys.argv[3] if len(sys.argv) > 3 else str(Path(__file__).parent / 'test_320x240.jpg')

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / 'backend'))
from app.services.esp32_ov3660 import (  # noqa: E402
    Ov3660Slave, I2C_START_RECV, I2C_START_SEND, I2C_WRITE, I2C_READ, I2C_FINISH,
)

ADDR = 0x3C
BUS = 1  # the S3-CAM's SCCB sits on I2C port 1

lib = ctypes.CDLL(os.path.abspath('libqemu-xtensa.so'))
W = ctypes.CFUNCTYPE(None, ctypes.c_int, ctypes.c_int)
I2C = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint16)
SPI = ctypes.CFUNCTYPE(ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint16)
UT = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint8)
RMT = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint32, ctypes.c_uint32)
GM = ctypes.CFUNCTYPE(None, ctypes.c_int, ctypes.c_int)
SB = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.POINTER(ctypes.c_uint8), ctypes.c_int)
TX = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32, ctypes.POINTER(ctypes.c_int32), ctypes.c_int)
RX = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32, ctypes.POINTER(ctypes.c_int32), ctypes.c_int)


class CB(ctypes.Structure):
    _fields_ = [('wp', W), ('dp', W), ('i2c', I2C), ('spi', SPI), ('uart', UT),
                ('pinmap', ctypes.c_void_p), ('rmt', RMT), ('gm', GM), ('sb', SB),
                ('i2s_tx', TX), ('i2s_rx', RX)]


uart = bytearray()
slave = Ov3660Slave(ADDR)
trace = {'events': 0, 'start_send': 0, 'start_recv': 0, 'write': 0, 'read': 0, 'nack': 0,
         'first': [], 'regs': set()}
ptr = {'v': 0}


def on_uart(_port, byte):
    uart.append(byte)


def on_i2c(bus, addr, ev):
    op = ev & 0xFF
    data = (ev >> 8) & 0xFF
    if bus != BUS or addr != ADDR:
        # Nothing else is on this bus: a start to another address is NACKed.
        if op in (I2C_START_RECV, I2C_START_SEND):
            trace['nack'] += 1
            return 1
        return 0
    trace['events'] += 1
    if op == I2C_START_SEND:
        trace['start_send'] += 1
        ptr['v'] = 0
    elif op == I2C_START_RECV:
        trace['start_recv'] += 1
    elif op == I2C_WRITE:
        trace['write'] += 1
        if slave.addr_bytes == 0:
            ptr['v'] = data
        elif slave.addr_bytes == 1:
            ptr['v'] = (ptr['v'] << 8) | data
        if slave.addr_bytes == 2:
            trace['regs'].add(ptr['v'])
    elif op == I2C_READ:
        trace['read'] += 1
    if len(trace['first']) < 24:
        trace['first'].append((bus, addr, op, data))
    return slave.handle_event(ev)


def on_tx(*_a):
    return None


def on_rx(_port, _bits, _ch, _rate, out, n):
    for i in range(n):
        out[i] = 0
    return n


pm = (ctypes.c_int16 * 65)(64, *range(64))
cb = CB(W(lambda a, b: None), W(lambda a, b: None), I2C(on_i2c), SPI(lambda a, b: 0),
        UT(on_uart), ctypes.cast(pm, ctypes.c_void_p).value, RMT(lambda a, b, c: None),
        GM(lambda a, b: None), SB(lambda a, b, c: None), TX(on_tx), RX(on_rx))
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))

args = [b'qemu', b'-M', b'esp32s3-picsimlab', b'-nographic', b'-L', os.getcwd().encode(),
        b'-drive', f'file={fw},if=mtd,format=raw'.encode()]
if os.environ.get('CAM_PSRAM_MB'):  # octal PSRAM, as the esp32-s3-cam board (N16R8) boots
    args += [b'-m', (os.environ['CAM_PSRAM_MB'] + 'M').encode(),
             b'-global', b'driver=ssi_psram,property=is_octal,value=true']
argv = (ctypes.c_char_p * len(args))(*args)
done = threading.Event()


def boot():
    lib.qemu_init(len(args), argv, None)
    done.set()
    lib.qemu_main_loop()


threading.Thread(target=boot, daemon=True).start()
done.wait(30)

lock = lib.bql_lock_impl
unl = lib.bql_unlock
jp = open(jpeg_path, 'rb').read()
lib.velxio_push_camera_frame.argtypes = [ctypes.c_char_p, ctypes.c_size_t]
t0 = time.time()
pushed = 0
while time.time() - t0 < secs:
    time.sleep(1.0)
    if lock:
        lock.argtypes = [ctypes.c_char_p, ctypes.c_int]
        lock(b'ov3660', 0)
    try:
        lib.velxio_push_camera_frame(jp, len(jp))
        pushed += 1
    finally:
        if unl:
            unl()

text = bytes(uart).decode('latin1')
frames = re.findall(r'CAM_FRAME n=(\d+) (\d+)x(\d+) len=(\d+) first=([0-9a-f]{4}) crc=([0-9a-f]{8})', text)
crcs = sorted({f[5] for f in frames})
sizes = sorted({f'{f[1]}x{f[2]}' for f in frames})
init = re.findall(r'CAM_INIT_(OK|FAIL)[^\n]*', text)
print('PUSHED %d frames of %d bytes' % (pushed, len(jp)))
print('I2C %r' % {k: v for k, v in trace.items() if k not in ('first', 'regs')})
print('I2C first events (bus, addr, op, data):', trace['first'])
print('I2C distinct registers written: %d, lowest %s highest %s' % (
    len(trace['regs']), hex(min(trace['regs'])) if trace['regs'] else '-',
    hex(max(trace['regs'])) if trace['regs'] else '-'))
print('SLAVE resets=%d id=0x%04x output=%dx%d format=%s jpeg=%s q=%d' % (
    slave.resets, (slave.regs[0x300A] << 8) | slave.regs[0x300B], slave.output_width,
    slave.output_height, slave.output_format, slave.jpeg, slave.jpeg_quality))
print('CAM_INIT', init[:1], 'frames', len(frames), 'sizes', sizes, 'crcs', crcs)
print('UART>>>')
print(text[-2500:])
print('<<<')
sys.stdout.flush()
sys.stderr.flush()
os._exit(0)

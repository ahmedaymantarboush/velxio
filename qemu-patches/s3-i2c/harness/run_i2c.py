#!/usr/bin/env python3
"""Run an ESP32-S3 firmware image on libqemu-xtensa.so (esp32s3-picsimlab) with a
set of I2C slaves behind the picsimlab_i2c host callback.

Usage: run_i2c.py FLASH.bin SECONDS

Slaves (bus = port, from the model):
  0x30  OV2640 SCCB: bank select via reg 0xFF, bank1 0x0A=0x26 0x0B=0x42,
        every other register a plain read/write register file.
  0x3C  SH1106 OLED: ACK everything, remember the last control byte/command.
  0x24  PN532: ACK writes, hand back an ACK frame on reads.
  any other address: NACK (return 1 on START).
"""
import ctypes, sys, os, threading, time

fw, secs = sys.argv[1], float(sys.argv[2])
lib = ctypes.CDLL(os.path.abspath('libqemu-xtensa.so'))

W = ctypes.CFUNCTYPE(None, ctypes.c_int, ctypes.c_int)
I2C = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint16)
SPI = ctypes.CFUNCTYPE(ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint16)
UT = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint8)
RMT = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint32, ctypes.c_uint32)
GM = ctypes.CFUNCTYPE(None, ctypes.c_int, ctypes.c_int)
SB = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.POINTER(ctypes.c_uint8), ctypes.c_int)
TX = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32,
                      ctypes.POINTER(ctypes.c_int32), ctypes.c_int)
RX = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint32,
                      ctypes.POINTER(ctypes.c_int32), ctypes.c_int)


class CB(ctypes.Structure):
    _fields_ = [('wp', W), ('dp', W), ('i2c', I2C), ('spi', SPI), ('uart', UT),
                ('pinmap', ctypes.c_void_p), ('rmt', RMT), ('gm', GM), ('sb', SB),
                ('i2s_tx', TX), ('i2s_rx', RX)]


uart = bytearray()
log = []           # (bus, addr, event)
counts = {}

# ---- slaves -------------------------------------------------------------
ov = {'bank': 0, 'ptr': 0, 'n': 0,
      'regs': {(1, 0x0A): 0x26, (1, 0x0B): 0x42, (1, 0x1C): 0x7F, (1, 0x1D): 0xA2}}
sh = {'n': 0, 'ctrl': None, 'cmds': [], 'data': []}
pn = {'n': 0, 'tx': [], 'rxpos': 0}
PN532_ACK = [0x00, 0x00, 0xFF, 0x00, 0xFF, 0x00, 0x00, 0x00]


def on_i2c(bus, addr, ev):
    op = ev & 0xFF
    data = (ev >> 8) & 0xFF
    log.append((bus, addr, op, data))
    key = (bus, addr, op)
    counts[key] = counts.get(key, 0) + 1

    if addr == 0x30:                                     # OV2640 SCCB
        if op == 1:            # START_SEND
            ov['n'] = 0
            return 0
        if op == 5:            # WRITE
            if ov['n'] == 0:
                ov['ptr'] = data
            else:
                if ov['ptr'] == 0xFF:
                    ov['bank'] = data & 1
                else:
                    ov['regs'][(ov['bank'], ov['ptr'])] = data
            ov['n'] += 1
            return 0
        if op == 6:            # READ
            return ov['regs'].get((ov['bank'], ov['ptr']), 0)
        return 0

    if addr == 0x3C:                                     # SH1106 OLED
        if op == 1:
            sh['n'] = 0
            return 0
        if op == 5:
            if sh['n'] == 0:
                sh['ctrl'] = data
            elif sh['ctrl'] == 0x00:
                sh['cmds'].append(data)
            else:
                sh['data'].append(data)
            sh['n'] += 1
            return 0
        if op == 6:
            return 0x00
        return 0

    if addr == 0x24:                                     # PN532
        if op == 1:
            pn['n'] = 0
            pn['tx'] = []
            pn['rxpos'] = 0
            return 0
        if op == 5:
            pn['tx'].append(data)
            pn['n'] += 1
            return 0
        if op == 6:
            v = PN532_ACK[pn['rxpos'] % len(PN532_ACK)]
            pn['rxpos'] += 1
            return v
        return 0

    # no device at this address
    if op in (0, 1):
        return 1
    return 0


def on_uart(i, b):
    uart.append(b)


cb = CB(W(lambda a, b: None), W(lambda a, b: None), I2C(on_i2c), SPI(lambda a, b: 0),
        UT(on_uart), ctypes.cast((ctypes.c_int16 * 65)(64, *range(64)),
                                 ctypes.c_void_p).value,
        RMT(lambda a, b, c: None), GM(lambda a, b: None), SB(lambda a, b, c: None),
        TX(lambda *a: None), RX(lambda *a: 0))
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))

args = [b'qemu', b'-M', b'esp32s3-picsimlab', b'-nographic', b'-L', os.getcwd().encode(),
        b'-drive', ('file=%s,if=mtd,format=raw' % fw).encode()]
argv = (ctypes.c_char_p * len(args))(*args)
done = threading.Event()


def t():
    lib.qemu_init(len(args), argv, None)
    done.set()
    lib.qemu_main_loop()


threading.Thread(target=t, daemon=True).start()
done.wait(30)
time.sleep(secs)

text = bytes(uart).decode('latin1')
sys.stderr.write('===== UART =====\n' + text + '\n===== END UART =====\n')

sys.stderr.write('===== I2C EVENT SUMMARY =====\n')
for k in sorted(counts):
    sys.stderr.write('bus=%d addr=0x%02x ev=%d n=%d\n' % (k[0], k[1], k[2], counts[k]))
sys.stderr.write('===== FIRST 60 EVENTS =====\n')
for e in log[:60]:
    sys.stderr.write('bus=%d addr=0x%02x ev=%d data=0x%02x\n' % e)
sys.stderr.write('===== SH1106 cmds=%s =====\n' % [hex(c) for c in sh['cmds'][:16]])
sys.stderr.write('===== PN532 tx=%s =====\n' % [hex(c) for c in pn['tx'][:16]])
sys.stderr.flush()
os._exit(0)

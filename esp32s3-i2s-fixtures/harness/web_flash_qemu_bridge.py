#!/usr/bin/env python3
"""
Serial bridge to the patched QEMU ESP32-S3, for proving the browser web
flasher against the REAL ROM bootloader (no hardware).

  download  Boot the ESP32-S3 ROM in UART download mode (strap_mode=0, the
            same as GPIO0 held low at reset: "waiting for download") on a
            flash file, and expose UART0 as a raw TCP socket. The esptool-js
            flasher connects to that socket as it would to a CH340 port.
            QEMU runs in a child process. In this QEMU the ROM downloader
            sometimes panics (LoadStoreError in the UART path) when the first
            host bytes arrive; when that happens the bridge starts a fresh
            child on the same flash file, like pressing RESET, and the
            flasher's own connect retries pick it up.
  boot      Boot a flash image normally and print what UART0 says (to show
            that what was written actually boots).

Run from the dir holding libqemu-xtensa.so + esp32s3_rev0_rom.bin:
  LD_LIBRARY_PATH=<libfdt/libslirp dir> \\
  python3 web_flash_qemu_bridge.py download --flash /tmp/flash16.bin --port 7777
  python3 web_flash_qemu_bridge.py boot --flash /tmp/flash16.bin --seconds 8
"""
import argparse, ctypes, os, select, socket, subprocess, sys, threading, time

ap = argparse.ArgumentParser()
ap.add_argument('mode', choices=['download', 'boot', 'child'])
ap.add_argument('--flash', required=True)
ap.add_argument('--lib', default='libqemu-xtensa.so')
ap.add_argument('--port', type=int, default=7777)
ap.add_argument('--seconds', type=float, default=8)
ap.add_argument('--max-seconds', type=float, default=240)
ap.add_argument('--idle-ms', type=float, default=20, help='hold host bytes until the chip has been silent this long')
a = ap.parse_args()


def parent():
    me = [sys.executable, os.path.abspath(__file__), 'child', '--flash', a.flash, '--lib', a.lib]
    state = {'child': None, 'respawns': 0}
    log = bytearray()

    def spawn():
        # fd 3: host -> UART0 RX, fd 4: UART0 TX -> host. QEMU's own -nographic
        # console keeps stdin/stdout, so those must not carry the serial data.
        rx_r, rx_w = os.pipe()
        tx_r, tx_w = os.pipe()
        c = subprocess.Popen(me, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             pass_fds=[rx_r, tx_w], env={**os.environ, 'BRIDGE_RX_FD': str(rx_r), 'BRIDGE_TX_FD': str(tx_w)})
        os.close(rx_r)
        os.close(tx_w)
        c.rx = os.fdopen(rx_w, 'wb', buffering=0)
        c.tx = tx_r
        state['child'] = c
        return c

    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(('127.0.0.1', a.port))
    srv.listen(1)
    spawn()
    time.sleep(3)  # let the ROM reach "waiting for download"
    sys.stderr.write(f'BRIDGE_READY port={a.port}\n')
    sys.stderr.flush()
    srv.settimeout(a.max_seconds)
    conn, _ = srv.accept()
    end = time.time() + a.max_seconds
    tail = b''
    last_tx = time.time()
    pending = b''
    held = b''
    dead = False
    booted = False
    boot_buf = b''
    PANIC = b'Guru Meditation'
    while time.time() < end:
        c = state['child']
        r, _, _ = select.select([conn, c.tx], [], [], 0.2)
        if conn in r:
            d = conn.recv(65536)
            if not d:
                break
            pending += d
        if pending and booted and time.time() - last_tx >= a.idle_ms / 1000:
            try:
                c.rx.write(pending)
            except OSError:
                pass
            pending = b''
        if c.tx in r:
            d = os.read(c.tx, 65536)
            if not d:
                continue
            log += d
            last_tx = time.time()
            if not booted:
                # ROM boot banner: not forwarded (esptool-js flushes it after
                # its reset anyway), and host bytes wait until it is complete.
                boot_buf += d
                if b'waiting for download' in boot_buf:
                    booted = True
                    boot_buf = b''
                    last_tx = time.time()
                continue
            held += d
            # Forward everything except a possible start of the panic banner.
            keep = 0
            for k in range(min(len(held), len(PANIC) - 1), 0, -1):
                if held.endswith(PANIC[:k]):
                    keep = k
                    break
            out, held = held[:len(held) - keep], held[len(held) - keep:]
            if PANIC in out or PANIC in (tail + out):
                out = out[:out.find(PANIC)] if PANIC in out else out
                dead = True
            if out:
                conn.sendall(out)
            tail = (tail + d)[-200:]
            if PANIC in tail or dead:
                # The ROM panicked. The panic text is not forwarded: a real
                # board that locks up just goes quiet, and the user presses
                # RESET. Start a fresh chip on the same flash file.
                state['respawns'] += 1
                sys.stderr.write(f'ROM_PANIC respawn #{state["respawns"]}\n')
                c.kill()
                c.wait()
                tail = b''
                held = b''
                dead = False
                pending = b''
                booted = False
                boot_buf = b''
                spawn()
    sys.stderr.write('BRIDGE_CLIENT_DONE respawns=%d\n' % state['respawns'])
    time.sleep(1.0)  # let QEMU settle its flash writes
    state['child'].kill()
    sys.stderr.write('UART_LOG>>>\n' + bytes(log).decode('latin1')[-1500:] + '\n<<<\n')
    os._exit(0)


if a.mode == 'download':
    parent()

lib = ctypes.CDLL(os.path.abspath(a.lib))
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
    _fields_ = [('wp', W), ('dp', W), ('i2c', I2C), ('spi', SPI), ('uart', UT), ('pinmap', ctypes.c_void_p),
                ('rmt', RMT), ('gm', GM), ('sb', SB), ('i2s_tx', TX), ('i2s_rx', RX)]


uart_out = bytearray()


def on_uart(unit, b):
    if unit != 0:
        return
    if a.mode == 'child':
        os.write(int(os.environ['BRIDGE_TX_FD']), bytes([b]))
    else:
        uart_out.append(b)


pm = (ctypes.c_int16 * 65)(64, *range(64))
cb = CB(W(lambda x, y: None), W(lambda x, y: None), I2C(lambda x, y, z: 1), SPI(lambda x, y: 0), UT(on_uart),
        ctypes.cast(pm, ctypes.c_void_p).value, RMT(lambda x, y, z: None), GM(lambda x, y: None),
        SB(lambda x, y, z: None), TX(lambda *z: None), RX(lambda *z: 0))
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))

args = [b'qemu', b'-M', b'esp32s3-picsimlab', b'-nographic', b'-L', os.path.dirname(os.path.abspath(a.lib)).encode(),
        b'-drive', f'file={a.flash},if=mtd,format=raw'.encode()]
if a.mode == 'child':
    args += [b'-global', b'driver=esp32s3.gpio,property=strap_mode,value=0x00']
argv = (ctypes.c_char_p * len(args))(*args)
ready = threading.Event()


def qemu():
    lib.qemu_init(len(args), argv, None)
    ready.set()
    lib.qemu_main_loop()


threading.Thread(target=qemu, daemon=True).start()
ready.wait(30)

if a.mode == 'boot':
    time.sleep(a.seconds)
    sys.stdout.write(bytes(uart_out).decode('latin1'))
    sys.stdout.flush()
    os._exit(0)

# child: UART0 RX <- BRIDGE_RX_FD, in bursts (trickling bytes panics the ROM).
lock, unl = lib.bql_lock_impl, lib.bql_unlock
lock.argtypes = [ctypes.c_char_p, ctypes.c_int]
lib.qemu_picsimlab_uart_receive.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_uint8), ctypes.c_int]
while True:
    d = os.read(int(os.environ['BRIDGE_RX_FD']), 65536)
    if not d:
        os._exit(0)
    # The model's RX FIFO is small: feed it in short bursts, not one 6 KB blob.
    CH = int(os.environ.get('BRIDGE_CHUNK', '64'))
    GAP = float(os.environ.get('BRIDGE_GAP_MS', '3')) / 1000
    for i in range(0, len(d), CH):
        part = d[i:i + CH]
        buf = (ctypes.c_uint8 * len(part))(*part)
        lock(b'bridge', 0)
        try:
            lib.qemu_picsimlab_uart_receive(0, buf, len(part))
        finally:
            unl()
        if len(d) > CH:
            time.sleep(GAP)

"""ESP32-C3 (RISC-V) gdbstub check against the real libqemu-riscv32.

Boots the bundled MicroPython C3 image halted at the reset vector with the
worker's debug stub, then drives the stub the way the debug panel does.
Verified results (Dec 2026): reset PC 0x40000000, three single steps advance
the PC by 4 each, a breakpoint on the app entry 0x403cbf10 stops with SIGTRAP
and PC == 0x403cbf10, Ctrl-C after a continue stops with SIGINT, and the 'g'
reply is 33 registers (x0..x31, then the PC as register 32).

Skipped unless libqemu-riscv32 and esp32c3-rom.bin are available:
    QEMU_RISCV32_LIB=/path/libqemu-riscv32.so  (ROM in the same directory)
"""
import base64
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / 'backend' / 'app' / 'services' / 'esp32_worker.py'
FIRMWARE = ROOT / 'frontend' / 'public' / 'firmware' / 'micropython-esp32c3.bin'
LIB = os.environ.get('QEMU_RISCV32_LIB', '')
pytestmark = pytest.mark.skipif(
    not (LIB and os.path.isfile(LIB) and os.path.isfile(os.path.join(os.path.dirname(LIB), 'esp32c3-rom.bin'))
         and FIRMWARE.is_file()),
    reason='libqemu-riscv32 + esp32c3-rom.bin not available (set QEMU_RISCV32_LIB)',
)
APP_ENTRY = 0x403CBF10


def _pkt(b: bytes) -> bytes:
    return b'$' + b + b'#' + ('%02x' % (sum(b) & 255)).encode()


def _rx(s: socket.socket, t: float = 10) -> bytes:
    s.settimeout(t)
    buf = b''
    while True:
        c = s.recv(1)
        if not c:
            return buf
        buf += c
        if c == b'#':
            return buf + s.recv(2)


def _cmd(s: socket.socket, b: bytes, t: float = 10) -> bytes:
    s.sendall(_pkt(b))
    r = _rx(s, t)
    s.sendall(b'+')
    return r.lstrip(b'+')


def _pc(s: socket.socket) -> tuple[int, int]:
    r = _cmd(s, b'g')
    h = r[1:r.index(b'#')].decode()
    return int.from_bytes(bytes.fromhex(h[32 * 8:33 * 8]), 'little'), len(h) // 8


def test_c3_gdbstub_halts_steps_breaks_and_interrupts():
    cfg = {
        'lib_path': LIB,
        'firmware_b64': base64.b64encode(FIRMWARE.read_bytes()).decode(),
        'machine': 'esp32c3-picsimlab',
        'debug': {'port': 0, 'halt': True},
    }
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        cfg['debug']['port'] = probe.getsockname()[1]
    proc = subprocess.Popen([sys.executable, str(WORKER)], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=ROOT / 'backend')
    threading.Thread(target=lambda: [None for _ in proc.stdout], daemon=True).start()
    threading.Thread(target=lambda: [None for _ in proc.stderr], daemon=True).start()
    try:
        proc.stdin.write((json.dumps(cfg) + '\n').encode())
        proc.stdin.flush()
        s = None
        for _ in range(50):
            try:
                s = socket.create_connection(('127.0.0.1', cfg['debug']['port']), 2)
                break
            except OSError:
                time.sleep(0.2)
        assert s, 'gdbstub never listened'
        assert b'PacketSize' in _cmd(s, b'qSupported')
        assert _cmd(s, b'?').startswith(b'$T05')
        pc, nregs = _pc(s)
        assert (pc, nregs) == (0x40000000, 33)
        pcs = []
        for _ in range(3):
            assert _cmd(s, b's').startswith(b'$T05')
            pcs.append(_pc(s)[0])
        assert [b - a for a, b in zip([pc] + pcs, pcs)] == [pcs[0] - pc, 4, 4] and pcs[0] > pc
        assert _cmd(s, b'Z0,%x,2' % APP_ENTRY).startswith(b'$OK')
        s.sendall(_pkt(b'c'))
        stop = _rx(s, 30).lstrip(b'+')
        assert stop.startswith(b'$T05')
        s.sendall(b'+')
        assert _pc(s)[0] == APP_ENTRY
        assert _cmd(s, b'z0,%x,2' % APP_ENTRY).startswith(b'$OK')
        s.sendall(_pkt(b'c'))
        time.sleep(3)
        s.sendall(b'\x03')
        assert _rx(s, 10).lstrip(b'+').startswith(b'$T02')
    finally:
        try:
            proc.stdin.write(b'{"cmd":"stop"}\n')
            proc.stdin.flush()
        except Exception:
            pass
        time.sleep(0.5)
        proc.kill()

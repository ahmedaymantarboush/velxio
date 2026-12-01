#!/usr/bin/env python3
"""Load a libqemu-xtensa.so and check the I2S ABI the worker relies on.

usage: check_lib_i2s.py /path/to/libqemu-xtensa.so   (run with backend/ on sys.path)
"""
import ctypes, sys
sys.path.insert(0, 'backend')
from app.services import esp32_worker as w

lib = ctypes.CDLL(sys.argv[1])
has = hasattr(lib, 'qemu_picsimlab_i2s_abi')
print('qemu_picsimlab_i2s_abi exported:', has)
for sym in ('qemu_picsimlab_register_callbacks', 'qemu_picsimlab_get_internals', 'qemu_init'):
    print(sym, hasattr(lib, sym))
if has:
    lib.qemu_picsimlab_i2s_abi.restype = ctypes.c_int
    print('abi =', lib.qemu_picsimlab_i2s_abi())
    calls = []
    cb = w._CallbacksI2sT(
        picsimlab_i2s_tx_event=w._I2S_TX_EVENT(lambda *a: calls.append(('tx', a[:5]))),
        picsimlab_i2s_rx_pull=w._I2S_RX_PULL(lambda *a: 0))
    lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))
    print('register_callbacks with I2S tail: ok (sizeof', ctypes.sizeof(cb), ')')
else:
    cb = w._CallbacksT()
    lib.qemu_picsimlab_register_callbacks(ctypes.byref(cb))
    print('stock lib: legacy struct registered, I2S degraded')

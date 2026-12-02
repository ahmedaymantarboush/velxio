import faulthandler; faulthandler.enable()
#!/usr/bin/env python3
"""ESP32-S3 per-pin / per-peripheral verification harness (worker level).

Boots a prebuilt flash image on the patched libqemu-xtensa (-M esp32s3-picsimlab)
through the same ctypes ABI the production worker uses, records every pin edge,
direction change, UART byte, I2C/SPI/RMT event, runs a scripted set of input
injections (qemu_picsimlab_set_pin), and writes a JSON result.

Usage:
  python3 run_pins.py FLASH.BIN SECONDS [--script script.json] [--rom-dir DIR] [--out result.json]

script.json: [{"t": 1.0, "pin": 9, "level": 0}, ...]  # seconds after boot
             An entry {"t": 0.1, "apin": 3, "value": 2048} instead injects an
             analog code (0..4095 on the 0-3300 mV scale) for an ADC channel
             through qemu_picsimlab_set_apin. Channel numbering: classic
             ESP32 = ADC1 0..7 then ADC2 8..17; S3 = ADC1 0..9 then ADC2 10..19.
The JSON result is compared by compare.py against an expectations file; both
sides keep raw evidence so the final table can say works / partial / not
emulated per pin and per peripheral, with numbers, not impressions.
"""
import argparse, ctypes, json, sys, threading, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from app.services import esp32_worker as w  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('flash')
    ap.add_argument('seconds', type=float)
    ap.add_argument('--script', default='')
    ap.add_argument('--rom-dir', default='.')
    ap.add_argument('--lib', default='./libqemu-xtensa.so')
    ap.add_argument('--out', default='')
    ap.add_argument('--gpio-count', type=int, default=49)
    ap.add_argument('--machine', default='esp32s3-picsimlab')
    ap.add_argument('--inject-on-uart', default='',
                    help='start the injection script when this UART marker appears '
                         '(script times become relative to the marker, not boot)')
    ap.add_argument('--psram-mb', type=int, default=0,
                    help='attach external PSRAM of this size (QEMU -m), like the worker cfg psram.mb')
    ap.add_argument('--psram-octal', action='store_true',
                    help='PSRAM is octal (ssi_psram.is_octal), like the worker cfg psram.octal')
    a = ap.parse_args()

    script = json.loads(Path(a.script).read_text()) if a.script else []
    lib = ctypes.CDLL(a.lib)
    lib.qemu_picsimlab_get_internals.restype = ctypes.c_void_p

    # Same BQL discipline as esp32_worker.py's set_pin command: an injected
    # edge can raise a guest GPIO interrupt from THIS (host) thread, and TCG
    # aborts the process with `tcg_handle_interrupt: assertion failed:
    # (bql_locked())` unless the Big QEMU Lock is held (issue #273).
    lock = unlock = None
    for ln, un in (('bql_lock_impl', 'bql_unlock'),
                   ('qemu_mutex_lock_iothread_impl', 'qemu_mutex_unlock_iothread')):
        try:
            lock, unlock = getattr(lib, ln), getattr(lib, un)
            lock.restype = None
            lock.argtypes = [ctypes.c_char_p, ctypes.c_int]
            unlock.restype = None
            unlock.argtypes = []
            break
        except AttributeError:
            lock = unlock = None
    if lock is None:
        print('WARNING: libqemu exports no BQL lock symbols; injected edges may abort qemu',
              file=sys.stderr)

    edges: dict[int, list] = {}          # gpio -> [(t_wall, level)]
    dirs: dict[int, list] = {}           # gpio -> [(t_wall, dir)]
    uart = bytearray()
    i2c_events: list = []
    spi_events: list = []
    rmt_events: list = []
    t0 = time.monotonic()

    def _gpio(slot: int) -> int:
        return int(w._PINMAP[slot]) if 1 <= slot <= a.gpio_count else slot

    def on_write(slot, val):
        edges.setdefault(_gpio(slot), []).append((round(time.monotonic() - t0, 6), val))

    def on_dir(slot, d):
        dirs.setdefault(_gpio(slot), []).append((round(time.monotonic() - t0, 6), d))

    def on_uart(i, v):
        uart.append(v)

    def on_i2c(i, addr, ev):
        i2c_events.append((round(time.monotonic() - t0, 6), i, addr, ev))
        return 0

    def on_spi(i, ev):
        spi_events.append((round(time.monotonic() - t0, 6), i, ev))
        return 0

    def on_rmt(ch, a_, b_):
        rmt_events.append((round(time.monotonic() - t0, 6), ch, a_, b_))

    def on_gm(gpio, sig):
        pass

    def on_spi_batch(i, data, n):
        spi_events.append((round(time.monotonic() - t0, 6), i,
                           'batch', [data[j] for j in range(min(n, 64))], n))

    i2s_tx = {'calls': 0, 'frames': 0, 'meta': set()}
    i2s_rx = {'calls': 0, 'frames': 0, 'meta': set()}

    def on_i2s_tx(port, bits, ch, rate, data, n):
        i2s_tx['calls'] += 1
        i2s_tx['frames'] += n
        i2s_tx['meta'].add((port, bits, ch, rate))

    def on_i2s_rx(port, bits, ch, rate, out, n):
        i2s_rx['calls'] += 1
        i2s_rx['meta'].add((port, bits, ch, rate))
        return 0

    keep = dict(
        write_pin=w._WRITE_PIN(on_write),
        dir_pin=w._DIR_PIN(on_dir),
        i2c=w._I2C_EVENT(on_i2c),
        spi=w._SPI_EVENT(on_spi),
        spi_batch=w._SPI_BATCH(on_spi_batch),
        uart=w._UART_TX(on_uart),
        rmt=w._RMT_EVENT(on_rmt),
        gm=w._GPIO_MATRIX_CB(on_gm),
        i2s_tx=w._I2S_TX_EVENT(on_i2s_tx),
        i2s_rx=w._I2S_RX_PULL(on_i2s_rx),
    )
    w._build_pinmap(a.gpio_count)
    kw = dict(
        picsimlab_write_pin=keep['write_pin'], picsimlab_dir_pin=keep['dir_pin'],
        picsimlab_i2c_event=keep['i2c'], picsimlab_spi_event=keep['spi'],
        picsimlab_uart_tx_event=keep['uart'],
        pinmap=ctypes.cast(w._PINMAP, ctypes.c_void_p).value,
        picsimlab_rmt_event=keep['rmt'], picsimlab_gpio_matrix_cb=keep['gm'],
        picsimlab_spi_event_batch=keep['spi_batch'])
    if hasattr(lib, 'qemu_picsimlab_i2s_abi'):
        cbs = w._CallbacksI2sT(
            picsimlab_i2s_tx_event=keep['i2s_tx'],
            picsimlab_i2s_rx_pull=keep['i2s_rx'], **kw)
    else:
        cbs = w._CallbacksT(**kw)
    lib.qemu_picsimlab_register_callbacks(ctypes.byref(cbs))

    args = [b'qemu', b'-M', a.machine.encode(), b'-nographic',
            b'-L', str(a.rom_dir).encode(),
            b'-drive', f'file={a.flash},if=mtd,format=raw'.encode()]
    if a.psram_mb > 0:
        args += [b'-m', f'{a.psram_mb}M'.encode()]
        if a.psram_octal:
            args += [b'-global', b'driver=ssi_psram,property=is_octal,value=true']
    argv = (ctypes.c_char_p * len(args))(*args)

    def run():
        lib.qemu_init(len(args), argv, None)
        lib.qemu_main_loop()

    threading.Thread(target=run, daemon=True).start()

    def injector():
        base = t0
        if a.inject_on_uart:
            marker = a.inject_on_uart.encode('latin1')
            while time.monotonic() - t0 < a.seconds and marker not in bytes(uart):
                time.sleep(0.05)
            base = time.monotonic()
        for step in sorted(script, key=lambda s: s['t']):
            dt = base + step['t'] - time.monotonic()
            if dt > 0:
                time.sleep(dt)
            if 'touch' in step:   # host-set touch counter: {"t":..,"touch":PAD,"raw":COUNT}
                lib.qemu_picsimlab_set_touch(step['touch'], step['raw'])
            elif 'apin' in step:
                lib.qemu_picsimlab_set_apin(int(step['apin']), int(step['value']))
            elif lock:
                lock(b'run_pins.py:inject', 0)
                try:
                    lib.qemu_picsimlab_set_pin(step['pin'] + 1, step['level'])
                finally:
                    unlock()
            else:
                lib.qemu_picsimlab_set_pin(step['pin'] + 1, step['level'])

    threading.Thread(target=injector, daemon=True).start()

    pulls: dict[int, int] = {}

    def poll_pulls():
        time.sleep(2.0)  # let qemu_init finish before touching internals
        while time.monotonic() - t0 < a.seconds:
            try:
                ptr = lib.qemu_picsimlab_get_internals(3)  # IOMUX per-GPIO regs
            except Exception:
                ptr = None
            if ptr:
                mux = (ctypes.c_uint32 * a.gpio_count).from_address(ptr)
                for g in range(a.gpio_count):
                    reg = int(mux[g])
                    pulls[g] = 1 if (reg >> 8) & 1 else (2 if (reg >> 7) & 1 else 0)
            time.sleep(0.25)

    threading.Thread(target=poll_pulls, daemon=True).start()

    while time.monotonic() - t0 < a.seconds:
        time.sleep(0.5)

    result = {
        'flash': a.flash,
        'seconds': a.seconds,
        'uart': uart.decode('latin1'),
        'edges': {str(k): v for k, v in edges.items()},
        'dirs': {str(k): v for k, v in dirs.items()},
        'pulls_final': pulls,
        'i2c_events': i2c_events,
        'spi_events': spi_events,
        'rmt_events': rmt_events,
        'i2s_tx': {'calls': i2s_tx['calls'], 'frames': i2s_tx['frames'],
                   'meta': sorted(i2s_tx['meta'])},
        'i2s_rx': {'calls': i2s_rx['calls'], 'frames': i2s_rx['frames'],
                   'meta': sorted(i2s_rx['meta'])},
        'edge_counts': {str(k): len(v) for k, v in edges.items()},
    }
    text = json.dumps(result, indent=1)
    if a.out:
        Path(a.out).write_text(text)
    else:
        print(text)
    os__exit = getattr(ctypes, 'os', None)  # avoid atexit hangs in qemu threads
    import os
    os._exit(0)


if __name__ == '__main__':
    sys.exit(main())

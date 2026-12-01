import faulthandler; faulthandler.enable()
import ctypes, sys, threading, time, os, math
sys.path.insert(0, 'backend')
from app.services import esp32_worker as w
flash, secs, rxmode = sys.argv[1], float(sys.argv[2]), (sys.argv[3] if len(sys.argv) > 3 else '')
lib = ctypes.CDLL('./libqemu-xtensa.so')
uart = bytearray(); tx = {'calls': 0, 'frames': 0, 'first': None, 'meta': set(), 'lastfew': []}
CAP = []
rx = {'calls': 0, 'frames': 0, 'meta': set()}
def on_uart(i, v): uart.append(v)
def on_tx(port, bits, ch, rate, data, n):
    if len(CAP) < 400000: CAP.extend(data[j] for j in range(n*ch))
    tx['calls'] += 1; tx['frames'] += n; tx['meta'].add((port, bits, ch, rate))
    if tx['first'] is None and n: tx['first'] = [data[j] for j in range(min(n*ch, 16))]
    if n: tx['lastfew'] = [data[j] for j in range(min(n*ch, 8))]
PH = [0]
def on_rx(port, bits, ch, rate, out, n):
    rx['calls'] += 1; rx['meta'].add((port, bits, ch, rate))
    if rxmode != 'tone': return 0
    for i in range(n):
        v = int(math.sin(2*math.pi*1000*PH[0]/rate) * (1 << 22)) << 8   # 24-bit left-justified
        PH[0] += 1
        for c in range(ch): out[i*ch + c] = v
    rx['frames'] += n
    return n
KEEP = dict(
    write_pin=w._WRITE_PIN(lambda p, v: None),
    dir_pin=w._DIR_PIN(lambda p, v: None),
    i2c=w._I2C_EVENT(lambda i, a, e: 0),
    spi=w._SPI_EVENT(lambda i, e: 0),
    uart=w._UART_TX(on_uart),
    rmt=w._RMT_EVENT(lambda c, a, b: None),
    gm=w._GPIO_MATRIX_CB(lambda g, s: None),
    tx=w._I2S_TX_EVENT(on_tx),
    rx=w._I2S_RX_PULL(on_rx))
cbs = w._CallbacksI2sT(
    picsimlab_write_pin=KEEP['write_pin'], picsimlab_dir_pin=KEEP['dir_pin'],
    picsimlab_i2c_event=KEEP['i2c'], picsimlab_spi_event=KEEP['spi'],
    picsimlab_uart_tx_event=KEEP['uart'],
    pinmap=ctypes.cast(w._PINMAP, ctypes.c_void_p).value,
    picsimlab_rmt_event=KEEP['rmt'], picsimlab_gpio_matrix_cb=KEEP['gm'],
    picsimlab_i2s_tx_event=KEEP['tx'], picsimlab_i2s_rx_pull=KEEP['rx'])
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cbs))
args = [b'qemu', b'-M', b'esp32s3-picsimlab', b'-nographic', b'-L', b'.',
        b'-drive', f'file={flash},if=mtd,format=raw'.encode()]
argv = (ctypes.c_char_p * len(args))(*args)
def run():
    lib.qemu_init(len(args), argv, None); lib.qemu_main_loop()
threading.Thread(target=run, daemon=True).start()
t0 = time.time(); shown = 0
while time.time() - t0 < secs: time.sleep(1)
sys.stderr.write('UART:\n' + uart.decode('latin1')[-3000:] + '\n')
sys.stderr.write(f'TX: calls={tx["calls"]} frames={tx["frames"]} meta={sorted(tx["meta"])} first={tx["first"]}\n')
sys.stderr.write(f'RX: calls={rx["calls"]} frames={rx["frames"]} meta={sorted(rx["meta"])}\n')

def analyze():
    import itertools
    ch = 2; L = CAP[0::2]; R = CAP[1::2]
    i0 = next((i for i, v in enumerate(L) if v), None)
    sys.stderr.write(f'captured frames={len(L)} first_nonzero_frame={i0}\n')
    if i0 is None: return
    for name, X, in (('L', L[i0:]), ('R', R[i0:])):
        zc = sum(1 for a, b in zip(X, X[1:]) if a < 0 <= b)
        secs_ = len(X) / 16000.0
        sys.stderr.write(f'{name}: peak={max(map(abs, X))} rising-zero-crossings={zc} => {zc/secs_:.1f} Hz over {secs_:.2f}s; head={X[:6]}\n')
analyze()
os._exit(0)

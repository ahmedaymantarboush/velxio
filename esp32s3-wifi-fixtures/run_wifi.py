"""Run an ESP32-S3 flash image on a built libqemu-xtensa with the esp32s3_wifi NIC
and print the UART log. Usage (from the repo root, lib and ROMs in cwd):
  python3 esp32s3-wifi-fixtures/run_wifi.py flash.bin SECONDS [nic|none|openeth]
Stops early when it sees VX_DONE or VX_FAIL."""
import ctypes, os, sys, threading, time
sys.path.insert(0, 'backend')
from app.services import esp32_worker as w

flash, secs = sys.argv[1], float(sys.argv[2])
nic = sys.argv[3] if len(sys.argv) > 3 else 'nic'
lib = ctypes.CDLL('./libqemu-xtensa.so')
uart = bytearray()
def on_uart(i, v):
    uart.append(v)
    sys.stdout.buffer.write(bytes([v])); sys.stdout.flush()
KEEP = dict(
    write_pin=w._WRITE_PIN(lambda p, v: None), dir_pin=w._DIR_PIN(lambda p, v: None),
    i2c=w._I2C_EVENT(lambda i, a, e: 0), spi=w._SPI_EVENT(lambda i, e: 0),
    uart=w._UART_TX(on_uart), rmt=w._RMT_EVENT(lambda c, a, b: None),
    gm=w._GPIO_MATRIX_CB(lambda g, s: None))
cbs = w._CallbacksT(
    picsimlab_write_pin=KEEP['write_pin'], picsimlab_dir_pin=KEEP['dir_pin'],
    picsimlab_i2c_event=KEEP['i2c'], picsimlab_spi_event=KEEP['spi'],
    picsimlab_uart_tx_event=KEEP['uart'],
    pinmap=ctypes.cast(w._PINMAP, ctypes.c_void_p).value,
    picsimlab_rmt_event=KEEP['rmt'], picsimlab_gpio_matrix_cb=KEEP['gm'])
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cbs))
args = [b'qemu', b'-M', b'esp32s3-picsimlab', b'-nographic', b'-L', b'.',
        b'-drive', f'file={flash},if=mtd,format=raw'.encode()]
if nic == 'nic':
    args += [b'-nic', b'user,model=esp32s3_wifi,net=192.168.4.0/24']
elif nic == 'openeth':
    args += [b'-nic', b'user,model=open_eth']
args += [b'-monitor', b'unix:/tmp/vxmon,server=on,wait=off',
         b'-d', b'unimp,guest_errors', b'-D', b'/tmp/qemu.log']
argv = (ctypes.c_char_p * len(args))(*args)
def run():
    lib.qemu_init(len(args), argv, None); lib.qemu_main_loop()
threading.Thread(target=run, daemon=True).start()
t0 = time.time()
while time.time() - t0 < secs:
    time.sleep(1)
    if b'VX_DONE' in uart or b'VX_FAIL' in uart: time.sleep(2); break
import socket, re, collections
def hmp(cmd, cpu=None):
    c = socket.socket(socket.AF_UNIX); c.settimeout(5); c.connect('/tmp/vxmon')
    try: c.recv(4096)
    except Exception: pass
    out = b''
    for line in ([f'cpu {cpu}'] if cpu is not None else []) + [cmd]:
        c.send((line + '\n').encode()); time.sleep(0.4)
        try: out = c.recv(65536)
        except Exception: pass
    c.close(); return out.decode('latin1')
try:
    pcs = collections.Counter()
    for i in range(16):
        for cpu in (0, 1):
            t = hmp('info registers', cpu)
            m = re.search(r'\bPC=([0-9a-fA-F]{8})', t) or re.search(r'pc[ =:]+(?:0x)?([0-9a-fA-F]{8})', t, re.I)
            if m: pcs[(cpu, m.group(1).lower())] += 1
        time.sleep(0.3)
    sys.stderr.write('\n[harness] PC samples (cpu, pc): ' + repr(pcs.most_common(12)) + '\n')
    sys.stderr.write('[harness] last info registers:\n' + t[:1200] + '\n')
except Exception as e:
    sys.stderr.write(f'[harness] monitor sampling failed: {e!r}\n')
try:
    cnt = collections.Counter()
    for ln in open('/tmp/qemu.log', errors='replace'):
        m = re.match(r'(.*?):\s*(?:unimplemented|Unimplemented).*?(?:read|write).*?offset\s+0x([0-9a-f]+)', ln)
        cnt[ln.strip()[:90]] += 1
    sys.stderr.write('[harness] top qemu.log lines:\n' + '\n'.join(f'{n:7d} {l}' for l, n in cnt.most_common(25)) + '\n')
except Exception as e:
    sys.stderr.write(f'[harness] no qemu.log: {e!r}\n')
sys.stderr.write(f'\n[harness] ran {time.time()-t0:.0f}s, uart bytes={len(uart)}\n')
os._exit(0)

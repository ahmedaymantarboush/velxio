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
        # The machine's UART TX also goes to QEMU's stdio chardev under -nographic, so
        # every byte reached the log twice (once from the chardev, once from the
        # picsimlab_uart_tx_event callback below). Null the chardev: the callback is
        # then the single source of the serial log.
        b'-serial', b'null',
        b'-drive', f'file={flash},if=mtd,format=raw'.encode()]
if nic == 'nic':
    args += [b'-nic', b'user,model=esp32s3_wifi,net=192.168.4.0/24']
elif nic == 'openeth':
    args += [b'-nic', b'user,model=open_eth']
args += [b'-gdb', b'tcp:127.0.0.1:1234',
         b'-d', b'unimp,guest_errors', b'-D', b'/tmp/qemu.log']
argv = (ctypes.c_char_p * len(args))(*args)
def run():
    lib.qemu_init(len(args), argv, None); lib.qemu_main_loop()
threading.Thread(target=run, daemon=True).start()
t0 = time.time()
while time.time() - t0 < secs:
    time.sleep(1)
    if b'VX_DONE' in uart or b'VX_FAIL' in uart: time.sleep(2); break
import subprocess, re, collections
elf = os.environ.get('VX_ELF')
gdb = os.environ.get('VX_GDB', 'xtensa-esp32s3-elf-gdb')
if elf and not (b'VX_DONE' in uart):
    for rnd in range(3):
        cmds = ['set pagination off', 'set confirm off', 'target remote 127.0.0.1:1234',
                'thread apply all bt 14', 'x/40i $pc-60', 'info registers', 'detach', 'quit']
        try:
            r = subprocess.run([gdb, '-q', '-batch', elf] + sum([['-ex', c] for c in cmds], []),
                               capture_output=True, text=True, timeout=60)
            sys.stderr.write(f'\n[harness] gdb sample {rnd}:\n' + (r.stdout + r.stderr)[-6000:] + '\n')
        except Exception as e:
            sys.stderr.write(f'[harness] gdb sample failed: {e!r}\n')
        time.sleep(4)
try:
    cnt = collections.Counter()
    for ln in open('/tmp/qemu.log', errors='replace'):
        m = re.match(r'(.*?):\s*(?:unimplemented|Unimplemented).*?(?:read|write).*?offset\s+0x([0-9a-f]+)', ln)
        cnt[ln.strip()[:90]] += 1
    sys.stderr.write('[harness] top qemu.log lines:\n' + '\n'.join(f'{n:7d} {l}' for l, n in cnt.most_common(25)) + '\n')
except Exception as e:
    sys.stderr.write(f'[harness] no qemu.log: {e!r}\n')
sys.stderr.write(f'\n[harness] ran {time.time()-t0:.0f}s, uart bytes={len(uart)}\n')
sys.stderr.write('--- serial (buffered, %d bytes) ---\n' % len(uart))
sys.stderr.write(uart.decode('utf-8', 'replace') + '\n')
os._exit(0)

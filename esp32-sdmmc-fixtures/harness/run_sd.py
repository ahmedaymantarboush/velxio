"""Run a sdmmc_fat flash image on libqemu-xtensa with an SD image on -drive if=sd.
usage (from repo root, lib + ROMs in cwd or -L dir):
  python3 esp32-sdmmc-fixtures/harness/run_sd.py LIB ROMDIR MACHINE FLASH SDIMG SECS
MACHINE: esp32-picsimlab | esp32s3-picsimlab ; SDIMG may be 'none'."""
import faulthandler; faulthandler.enable()
import ctypes, sys, threading, time
sys.path.insert(0, 'backend')
from app.services import esp32_worker as w
libp, romdir, machine, flash, sd, secs = sys.argv[1:7]
lib = ctypes.CDLL(libp)
uart = bytearray()
KEEP = dict(
    write_pin=w._WRITE_PIN(lambda p, v: None), dir_pin=w._DIR_PIN(lambda p, v: None),
    i2c=w._I2C_EVENT(lambda i, a, e: 0), spi=w._SPI_EVENT(lambda i, e: 0),
    uart=w._UART_TX(lambda i, v: uart.append(v)), rmt=w._RMT_EVENT(lambda c, a, b: None),
    gm=w._GPIO_MATRIX_CB(lambda g, s: None))
try:
    cbs = w._CallbacksI2sT(
        picsimlab_write_pin=KEEP['write_pin'], picsimlab_dir_pin=KEEP['dir_pin'],
        picsimlab_i2c_event=KEEP['i2c'], picsimlab_spi_event=KEEP['spi'],
        picsimlab_uart_tx_event=KEEP['uart'],
        pinmap=ctypes.cast(w._PINMAP, ctypes.c_void_p).value,
        picsimlab_rmt_event=KEEP['rmt'], picsimlab_gpio_matrix_cb=KEEP['gm'],
        picsimlab_i2s_tx_event=w._I2S_TX_EVENT(lambda *a: None),
        picsimlab_i2s_rx_pull=w._I2S_RX_PULL(lambda *a: 0))
except Exception:
    cbs = w._CallbacksT(
        picsimlab_write_pin=KEEP['write_pin'], picsimlab_dir_pin=KEEP['dir_pin'],
        picsimlab_i2c_event=KEEP['i2c'], picsimlab_spi_event=KEEP['spi'],
        picsimlab_uart_tx_event=KEEP['uart'],
        pinmap=ctypes.cast(w._PINMAP, ctypes.c_void_p).value,
        picsimlab_rmt_event=KEEP['rmt'], picsimlab_gpio_matrix_cb=KEEP['gm'])
lib.qemu_picsimlab_register_callbacks(ctypes.byref(cbs))
args = [b'qemu', b'-M', machine.encode(), b'-nographic', b'-L', romdir.encode(),
        b'-drive', f'file={flash},if=mtd,format=raw'.encode()]
if sd != 'none':
    args += [b'-drive', f'file={sd},if=sd,format=raw'.encode()]
argv = (ctypes.c_char_p * len(args))(*args)
def run():
    lib.qemu_init(len(args), argv, None); lib.qemu_main_loop()
threading.Thread(target=run, daemon=True).start()
t0 = time.time()
while time.time() - t0 < float(secs): time.sleep(1)
sys.stdout.write(uart.decode('latin1')[-4000:] + '\n'); sys.stdout.flush()
import os; os._exit(0)

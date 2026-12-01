# Web flash for ESP32 boards (keyless)

`src/lib/espWebFlasher.ts` implements the `WebFlashImpl` seam in `src/lib/proWebFlash.ts`
with esptool-js over Web Serial. `main.tsx` installs it if no other implementation did.

Flow: pick port, validate the merged image (bootloader header at the chip's offset, chip id,
partition table at 0x8000), connect (default_reset, 115200), check the chip is the board's chip,
run the stub, switch to 460800, read the flash id, detect flash size and write it into the
image header, write at 0x0 (compressed, MD5-verified), hard reset, disconnect.

Two esptool-js 0.6.1/0.7.1 bugs are worked around:
- `main()` reads an ESP32 eFuse address on an S3 (`getChipRevision` is inherited). The flasher runs
  the same steps without that read.
- `after('hard_reset')` does not pull EN low. The flasher pulses RTS itself.

## Tests
- `npx vitest run src/__tests__/espWebFlasher.test.ts` : fake S3 ROM + CH340 auto-reset model (12 tests).
- `src/__tests__/espWebFlasher.qemu.test.ts` : runs only when `QEMU_UART_PORT` is set. Start
  `esp32s3-i2s-fixtures/harness/web_flash_qemu_bridge.py download --flash FLASH16.bin --port PORT`
  first (needs `QEMU_ESP32_LIB`/libqemu .so, S3 ROM beside it, libfdt/libslirp on LD_LIBRARY_PATH).

## QEMU result
Real S3 ROM in UART download mode: SYNC, READ_REG, chip detect, MEM_BEGIN/DATA/END, stub upload and
stub start ("OHAI") all work. After the stub starts, the emulated SPI flash controller makes the
stub fault when erasing, so the flash write is NOT proven in QEMU. The ROM's own (non-stub)
flash commands reject the compressed flow.

## Needs a physical board
CH340 DTR/RTS auto-reset timing on the S3-CAM board (else hold BOOT, tap RESET), 460800 baud
stability, the real write + MD5 verify, hard reset into the app, USB-JTAG (PID 0x1001) boards.

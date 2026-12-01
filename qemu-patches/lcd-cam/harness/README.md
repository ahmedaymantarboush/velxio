# Fixture harness

`run_fw.py FLASH.bin [seconds] [stdin-json-cmd ...]` boots a fixture flash image through
`backend/app/services/esp32_worker.py` (machine esp32s3-picsimlab, libqemu-xtensa.so and the ROM
blobs in this script's directory) and prints worker events plus UART0. `FEED_RX=1` answers every
`i2s_rx_request` with a 1 kHz 24-bit sine. Needs the worker from feat/i2s (I2S host bridge).
`WORKER=<file>` picks another worker script from app/services.

Results on QEMU 31ac3334 + i2s-device efedc913 + wiring 5cc4b44d + lcd-cam 32b3e106:
tx_sine_16/24 and rx_mic pass (rx sine round trip exact). cam_ov2640 does not reach app_main:
it boots with CONFIG_SPIRAM_MODE_OCT and QEMU's PSRAM model answers as quad on SPI1, so
`octal_psram: PSRAM chip is not connected` loops and the chip reboots.

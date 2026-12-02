# ESP32-S3-CAM octal PSRAM: before / after

Fixture: esp32s3-pin-fixtures/out/pin_matrix_esp32s3octal.flash.bin (IDF v5.5.4, CONFIG_SPIRAM_MODE_OCT, 80 MHz),
library qemu-assets-linux-x86_64-f6e59c7f (sha256 f6e59c7f...a0d262f), ROMs from the same release.

Cause: the QEMU model (hw/misc/ssi_psram.c) already emulates octal PSRAM, but the machine only attaches it with
`-m <MB>` and `-global driver=ssi_psram,property=is_octal,value=true`. The app/worker passes both
(esp32_worker.py cfg psram {mb, octal}); run_pins.py did not. New flags: `--psram-mb 8 --psram-octal`.

## BEFORE (no PSRAM args)
```
E (425) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu_start: Failed to init external RAM!
abort() was called at PC 0x4200236f on core 0
E (1013) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu_start: Failed to init external RAM!
abort() was called at PC 0x4200236f on core 0
E (1585) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu_start: Failed to init external RAM!
abort() was called at PC 0x4200236f on core 0
E (2162) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu_start: Failed to init external RAM!
abort() was called at PC 0x4200236f on core 0
E (2730) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu_start: Failed to init external RAM!
abort() was called at PC 0x4200236f on core 0
E (3300) octal_psram: PSRAM chip is not connected, or wrong PSRAM line mode
E cpu
```
(boot loop, PV_BEGIN never reached)

## AFTER (`--psram-mb 8 --psram-octal`)
```
I (415) octal_psram: vendor id    : 0x0d (AP)
I (419) octal_psram: dev id       : 0x02 (generation 3)
I (419) octal_psram: density      : 0x03 (64 Mbit)
I (420) octal_psram: good-die     : 0x01 (Pass)
I (420) octal_psram: Latency      : 0x01 (Fixed)
I (425) octal_psram: VCC          : 0x00 (1.8V)
I (425) octal_psram: SRF          : 0x01 (Fast Refresh)
I (426) octal_psram: BurstType    : 0x01 (Hybrid Wrap)
I (426) octal_psram: BurstLen     : 0x01 (32 Byte)
I (427) octal_psram: Readlatency  : 0x02 (10 cycles@Fixed)
I (427) octal_psram: DriveStrength: 0x00 (1/1)
I (444) esp_psram: Found 8MB PSRAM device
I (445) esp_psram: Speed: 80MHz
I (448) cpu_start: Multicore app
I (487) esp_psram: SPI SRAM memory test OK
I (512) cpu_start: GPIO 44 and 43 are used as console UART I/O pins
I (527) cpu_start: Pro cpu start user code
I (531) cpu_start: cpu freq: 160000000 Hz
I (544) esp_psram: Adding pool of 8192K of PSRAM memory to heap allocator
I (610) esp_psram: Reserving pool of 32K of internal memory for DMA/internal allocations
PV_PSRAM begin
PV_PSRAM size=8388608 expect=8388608
PV_PSRAM heap_free=8386156
PV_PSRAM block=0x3c040998 external=1
PV_PSRAM pattern words=1048576 mismatches=0
PV_PSRAM byte_write b1=0xa5 b4097=0x5a expect=0xa5,0x5a
PV_PSRAM memcpy_cmp=0 expect=0
PV_PSRAM done
```
Expected values: size=8388608 (8 MB), pattern mismatches=0 over 1048576 words (4 MB), byte writes 0xa5/0x5a, memcmp 0.

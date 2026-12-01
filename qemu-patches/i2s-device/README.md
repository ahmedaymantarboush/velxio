# ESP32-S3 I2S controller (QEMU patch series)

Base: `qemu-source-31ac3334` (velxio.dev license download, sha256
3e539ff1101e4859220e5f684cb9b5be9eb48d6477f2ba0467d63e400043db56).
Apply from the QEMU tree root: `patch -p1 < 0001-*.patch && patch -p1 < 0002-*.patch`
(or `git am` inside a git checkout of that tree).

1. `0001` hw/dma/esp_gdma: streaming read/write API (per-channel cursor). The
   existing `esp_gdma_read_channel` / `write_channel` restart at the head of
   the descriptor list on each call, which is right for AES/SHA but not for a
   peripheral that streams audio through a descriptor ring.
2. `0002` hw/misc/esp32s3_i2s.c + include/hw/misc/esp32s3_i2s.h, added to the
   `CONFIG_XTENSA_ESP32S3` list in hw/misc/meson.build.

`src/` mirrors the final file contents for convenience.

Device: `TYPE_ESP32S3_I2S` ("esp32s3.i2s"), props `port` (0/1) and link `gdma`
(set before realize), MMIO 0x1000, sysbus IRQ 0 (level). Machine wiring is in
the separate wiring patch series (feat/qemu-i2s-wiring).

Host hooks (declared in the header, defined in hw/xtensa/esp32_picsimlab.c):
    void (*picsimlab_i2s_tx_event)(uint8_t port, uint8_t bits, uint8_t channels,
                                   uint32_t rate, const int32_t *data, int nframes);
    int  (*picsimlab_i2s_rx_pull)(uint8_t port, uint8_t bits, uint8_t channels,
                                  uint32_t rate, int32_t *out, int nframes);
Samples: interleaved int32, left-justified at `bits` (plain signed value).

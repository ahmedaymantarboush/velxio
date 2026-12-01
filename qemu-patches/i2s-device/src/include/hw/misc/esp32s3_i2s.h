/*
 * ESP32-S3 I2S controller (I2S0 @ 0x6000F000, I2S1 @ 0x6002D000), standard
 * (Philips / MSB / PCM-short) mode, TX and RX through GDMA.
 *
 * Host side: the controller hands every block of audio the guest clocks out
 * to picsimlab_i2s_tx_event() and fetches every block the guest clocks in from
 * picsimlab_i2s_rx_pull(). Both hooks are defined (with non-NULL placeholder
 * defaults) in hw/xtensa/esp32_picsimlab.c and replaced by the host through
 * qemu_picsimlab_register_callbacks().
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
#pragma once

#include "hw/sysbus.h"
#include "hw/dma/esp_gdma.h"
#include "qemu/timer.h"
#include "qom/object.h"

#define TYPE_ESP32S3_I2S "esp32s3.i2s"
OBJECT_DECLARE_SIMPLE_TYPE(Esp32s3I2sState, ESP32S3_I2S)

#define ESP32S3_I2S_REGS_SIZE     0x1000
#define ESP32S3_I2S_MAX_FRAMES    2048     /* per pacing tick, upper bound */

/*
 * Host hooks. Samples are interleaved signed int32, one frame = `channels`
 * values, each LEFT-JUSTIFIED at `bits` (a 24-bit sample is a plain signed
 * value in -2^23..2^23-1). `bits` is 8..32, `channels` is 1 or 2.
 *
 * rx_pull returns how many frames it wrote (0..nframes); the controller pads
 * the remainder with the idle level (0). Both run on the QEMU iothread.
 */
extern void (*picsimlab_i2s_tx_event)(uint8_t port, uint8_t bits, uint8_t channels,
                                      uint32_t rate, const int32_t *data, int nframes);
extern int  (*picsimlab_i2s_rx_pull)(uint8_t port, uint8_t bits, uint8_t channels,
                                     uint32_t rate, int32_t *out, int nframes);

struct Esp32s3I2sState {
    SysBusDevice parent_obj;

    MemoryRegion iomem;
    qemu_irq irq;

    /* Properties */
    ESPGdmaState *gdma;     /* link "gdma" */
    uint8_t port;           /* 0 = I2S0, 1 = I2S1 */

    uint32_t regs[ESP32S3_I2S_REGS_SIZE / 4];
    uint32_t int_raw;
    uint32_t int_ena;

    QEMUTimer *tx_timer;
    QEMUTimer *rx_timer;
    bool tx_running;
    bool rx_running;
    int64_t tx_last_ns;
    int64_t rx_last_ns;
    double tx_resid;        /* fractional frames carried between ticks */
    double rx_resid;

    uint8_t  dma_buf[ESP32S3_I2S_MAX_FRAMES * 8];
    int32_t  pcm_buf[ESP32S3_I2S_MAX_FRAMES * 2];
};

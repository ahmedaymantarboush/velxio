/*
 * ESP32-S3 I2S0 / I2S1, standard (Philips) mode over GDMA.
 *
 * Velxio addition (GPL-2.0-or-later). Not modelled: PDM, TDM, LCD/camera
 * modes, slave mode, 8/12/20-bit samples packed into odd FIFO widths.
 */
#pragma once

#include "hw/sysbus.h"
#include "hw/dma/esp_gdma.h"

#define TYPE_ESP32S3_I2S "misc.esp32s3.i2s"
#define ESP32S3_I2S(obj) OBJECT_CHECK(Esp32s3I2sState, (obj), TYPE_ESP32S3_I2S)

#define ESP32S3_I2S_REG_COUNT 0x24   /* 0x00..0x8C in words */

typedef struct Esp32s3I2sState {
    SysBusDevice parent_obj;

    MemoryRegion iomem;
    qemu_irq irq;
    ESPGdmaState *gdma;       /* link property "gdma" */
    uint32_t port;            /* property "port": 0 = I2S0, 1 = I2S1 */

    uint32_t regs[ESP32S3_I2S_REG_COUNT];
    uint32_t int_raw, int_ena;

    QEMUTimer *timer;
    int64_t last_ns;
    double tx_frac, rx_frac;  /* fractional frames carried between ticks */
} Esp32s3I2sState;

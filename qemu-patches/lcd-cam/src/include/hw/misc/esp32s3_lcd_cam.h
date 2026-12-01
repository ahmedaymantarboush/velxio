/*
 * ESP32-S3 LCD_CAM controller, camera (DVP receive) side only.
 *
 * Base 0x60041000, interrupt source ETS_LCD_CAM_INTR_SOURCE (24, level). The
 * LCD (transmit) half is not modelled: its registers read back what was
 * written. Pixel data reaches the guest through the GDMA IN channel bound to
 * peripheral id GDMA_LCDCAM (5), using the streaming API added by the I2S
 * series (esp_gdma_stream_write_periph).
 *
 * Host side: velxio_push_camera_frame(buf, len) (hw/misc/velxio_camera_export.c)
 * hands the device the next frame. No separate hook table entry is needed.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */
#pragma once

#include "hw/sysbus.h"
#include "hw/dma/esp_gdma.h"
#include "qemu/timer.h"
#include "qom/object.h"

#define TYPE_ESP32S3_LCD_CAM "esp32s3.lcd_cam"
OBJECT_DECLARE_SIMPLE_TYPE(Esp32s3LcdCamState, ESP32S3_LCD_CAM)

#define ESP32S3_LCD_CAM_REGS_SIZE   0x100
#define ESP32S3_LCD_CAM_MAX_FRAME   (512 * 1024)
#define ESP32S3_LCD_CAM_STAGE_SIZE  0x10000     /* cam_rec_data_bytelen is 16 bit */

struct Esp32s3LcdCamState {
    SysBusDevice parent_obj;

    MemoryRegion iomem;
    qemu_irq irq;

    /* Property: link "gdma" (set before realize) */
    ESPGdmaState *gdma;

    uint32_t regs[ESP32S3_LCD_CAM_REGS_SIZE / 4];
    uint32_t int_raw;
    uint32_t int_ena;

    QEMUTimer *vsync_timer;     /* frame cadence (VSYNC) */
    QEMUTimer *dma_timer;       /* one EOF-sized chunk per tick */

    /* Latest frame from the host (owned copy), replaced by push_frame */
    uint8_t *host_frame;
    size_t   host_frame_len;
    uint64_t host_frame_seq;

    /* Frame currently being delivered */
    uint8_t *cur;
    size_t   cur_len;
    size_t   cur_pos;
    bool     cur_jpeg;
    uint32_t cur_sent;          /* bytes handed to GDMA for this frame */
    bool     in_frame;
    int64_t  frame_start_ns;    /* earliest virtual time the armed frame's data starts */
    bool     armed;             /* a VSYNC passed; next DMA start gets a frame */

    /* A chunk that GDMA did not fully accept yet */
    uint8_t  stage[ESP32S3_LCD_CAM_STAGE_SIZE];
    uint32_t stage_len;
    uint32_t stage_off;
    bool     stage_last;

    bool     xclk_warned;
};

/**
 * Hand the device a frame (JPEG bytes, or raw bytes for a raw-format sketch).
 * Replaces any frame not yet started. A NULL buffer or zero length clears it.
 * Must be called with the BQL held (the Python worker does).
 */
void esp32s3_lcd_cam_push_frame(Esp32s3LcdCamState *s, const uint8_t *buf,
                                size_t len);

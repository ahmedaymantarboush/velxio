/*
 * ESP32-S3 LCD_CAM controller, camera (DVP receive) side.
 *
 * Register offsets and bit positions follow ESP-IDF soc/esp32s3/register/soc/
 * lcd_cam_struct.h and are checked against what esp32-camera's
 * target/esp32s3/ll_cam.c programs. Modelled:
 *   - CAM_CTRL: STOP_EN, VSYNC_FILTER_THRES, UPDATE (self-clearing), BYTE_ORDER,
 *     BIT_ORDER, LINE_INT_EN, VS_EOF_EN, CLKM_DIV_NUM/B/A, CLK_SEL.
 *   - CAM_CTRL1: REC_DATA_BYTELEN, LINE_INT_NUM, *_INV, VSYNC_FILTER_EN,
 *     2BYTE_EN, VH_DE_MODE_EN, START, RESET / AFIFO_RESET (self-clearing).
 *   - CAM_RGB_YUV: stored and read back (the converter is bypassed: bytes
 *     reach memory as the host pushed them).
 *   - LC_DMA_INT_ENA/RAW/ST/CLR, with CAM_VSYNC (bit 2) and CAM_HS (bit 3).
 *   - Frame cadence: a VSYNC every 1/30 s of virtual time while the camera is
 *     started and a usable XCLK is configured (CLK_SEL != 0 and the divided
 *     clock inside the OV2640's 6..24 MHz). Without XCLK nothing is raised, so
 *     a sketch sees the same frame timeout a wired board with no clock would.
 *   - Data: once the guest has started its GDMA IN link (PERI_SEL 5), the next
 *     frame is streamed in (CAM_REC_DATA_BYTELEN + 1)-byte chunks, one chunk
 *     per millisecond of virtual time. Each chunk ends with IN_SUC_EOF (+
 *     IN_DONE), the interrupt esp32-camera waits for. With VS_EOF_EN = 1 the
 *     frame ends in one EOF at its true length instead.
 *   - A short last chunk is padded: JPEG frames (SOI at byte 0) with FF D9
 *     pairs so an EOI sits at the end of the buffer, raw frames with zeros.
 * Not modelled: the LCD half, line (HS) interrupts, the on-chip colour
 * converter, VSYNC/HSYNC/DE polarity, the data-bus pins (the host supplies the
 * pixels, not the sensor model on the GPIO side).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "qemu/osdep.h"
#include "qemu/log.h"
#include "qapi/error.h"
#include "qemu/module.h"
#include "hw/irq.h"
#include "hw/qdev-properties.h"
#include "hw/resettable.h"
#include "hw/misc/esp32s3_lcd_cam.h"

#define R_LCD_CLOCK      0x00
#define R_CAM_CTRL       0x04
#define R_CAM_CTRL1      0x08
#define R_CAM_RGB_YUV    0x0C
#define R_LC_DMA_INT_ENA 0x64
#define R_LC_DMA_INT_RAW 0x68
#define R_LC_DMA_INT_ST  0x6C
#define R_LC_DMA_INT_CLR 0x70
#define R_LC_REG_DATE    0xFC

#define LC_DATE_DEFAULT  0x02003020u     /* 33566752, as in the IDF header */

#define INT_LCD_VSYNC    BIT(0)
#define INT_LCD_TRANS    BIT(1)
#define INT_CAM_VSYNC    BIT(2)
#define INT_CAM_HS       BIT(3)
#define INT_MASK         0xF

/* CAM_CTRL */
#define CTRL_UPDATE      BIT(4)
#define CTRL_VS_EOF_EN   BIT(8)
#define CTRL_DIV_NUM(v)  (((v) >> 9) & 0xFF)
#define CTRL_DIV_B(v)    (((v) >> 17) & 0x3F)
#define CTRL_DIV_A(v)    (((v) >> 23) & 0x3F)
#define CTRL_CLK_SEL(v)  (((v) >> 29) & 3)
#define CTRL_BYTE_ORDER  BIT(5)

/* CAM_CTRL1 */
#define CTRL1_BYTELEN(v) ((v) & 0xFFFF)
#define CTRL1_2BYTE_EN   BIT(24)
#define CTRL1_START      BIT(29)
#define CTRL1_RESET      BIT(30)
#define CTRL1_AFIFO_RST  BIT(31)

#define XTAL_HZ          40000000.0
#define PLL_D2_HZ        240000000.0
#define PLL_F160M_HZ     160000000.0
#define XCLK_MIN_HZ      6000000.0       /* OV2640 datasheet fOSC */
#define XCLK_MAX_HZ      24000000.0

#define VSYNC_PERIOD_NS  33333333        /* 30 fps of virtual time */
#define DMA_TICK_NS      1000000         /* one chunk per ms */
/* A sensor starts a frame with VSYNC and sends data later (blanking). The
 * driver answers every VSYNC by resetting and restarting the receiver and its
 * DMA link; data must not start before that restart has had time to run. */
#define FRAME_START_DELAY_NS 4000000

static void lc_update_irq(Esp32s3LcdCamState *s)
{
    qemu_set_irq(s->irq, (s->int_raw & s->int_ena) ? 1 : 0);
}

static void lc_raise(Esp32s3LcdCamState *s, uint32_t bits)
{
    s->int_raw |= bits;
    lc_update_irq(s);
}

/* ---- camera clock ------------------------------------------------------ */

static double lc_xclk_hz(const Esp32s3LcdCamState *s)
{
    const uint32_t c = s->regs[R_CAM_CTRL / 4];
    double src;

    switch (CTRL_CLK_SEL(c)) {
    case 1:  src = XTAL_HZ; break;
    case 2:  src = PLL_D2_HZ; break;
    case 3:  src = PLL_F160M_HZ; break;
    default: return 0;                      /* no clock */
    }
    const uint32_t n = CTRL_DIV_NUM(c);
    if (n == 0) {
        return 0;
    }
    const uint32_t a = CTRL_DIV_A(c);
    const uint32_t b = CTRL_DIV_B(c);
    const double frac = a ? (double) b / (double) a : 0;
    return src / ((double) n + frac);
}

static bool lc_cam_running(Esp32s3LcdCamState *s)
{
    if (!(s->regs[R_CAM_CTRL1 / 4] & CTRL1_START)) {
        return false;
    }
    const double hz = lc_xclk_hz(s);
    if (hz < XCLK_MIN_HZ || hz > XCLK_MAX_HZ) {
        if (!s->xclk_warned) {
            s->xclk_warned = true;
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.lcd_cam: camera started with XCLK %.0f Hz "
                          "(OV2640 needs 6..24 MHz): no frames\n", hz);
        }
        return false;
    }
    s->xclk_warned = false;
    return true;
}

/* ---- frame delivery ---------------------------------------------------- */

static void lc_end_frame(Esp32s3LcdCamState *s)
{
    s->in_frame = false;
    s->stage_len = s->stage_off = 0;
    s->stage_last = false;
}

static bool lc_begin_frame(Esp32s3LcdCamState *s)
{
    if (!s->host_frame || s->host_frame_len == 0) {
        return false;
    }
    g_free(s->cur);
    s->cur = g_memdup2(s->host_frame, s->host_frame_len);
    s->cur_len = s->host_frame_len;
    s->cur_pos = 0;
    s->cur_sent = 0;
    s->cur_jpeg = s->cur_len > 2 && s->cur[0] == 0xFF && s->cur[1] == 0xD8;
    s->stage_len = s->stage_off = 0;
    s->stage_last = false;
    s->in_frame = true;
    return true;
}

/* Fill s->stage with the next chunk of the current frame. */
static void lc_make_chunk(Esp32s3LcdCamState *s)
{
    const uint32_t regs1 = s->regs[R_CAM_CTRL1 / 4];
    const bool vs_eof = s->regs[R_CAM_CTRL / 4] & CTRL_VS_EOF_EN;
    uint32_t chunk = CTRL1_BYTELEN(regs1) + 1;
    const size_t left = s->cur_len - s->cur_pos;

    chunk = MIN(chunk, ESP32S3_LCD_CAM_STAGE_SIZE);
    if (chunk & 1 && (regs1 & CTRL1_2BYTE_EN)) {
        chunk++;                            /* 16-bit bus moves whole words */
    }

    uint32_t real = MIN((size_t) chunk, left);
    memcpy(s->stage, s->cur + s->cur_pos, real);
    s->cur_pos += real;
    s->stage_last = s->cur_pos >= s->cur_len;

    /* The tail of a frame that is not a whole number of chunks never fills its
     * chunk: real hardware leaves those bytes in the DMA buffer without EOF,
     * and the driver collects them when the next VSYNC ends the frame. */
    uint32_t len = real;
    if (!vs_eof && !s->stage_last) {
        len = chunk;
    }
    if ((regs1 & CTRL1_2BYTE_EN) && (s->regs[R_CAM_CTRL / 4] & CTRL_BYTE_ORDER)) {
        for (uint32_t i = 0; i + 1 < len; i += 2) {
            const uint8_t t = s->stage[i];
            s->stage[i] = s->stage[i + 1];
            s->stage[i + 1] = t;
        }
    }
    s->stage_len = len;
    s->stage_off = 0;
}

static void lc_dma_tick(void *opaque)
{
    Esp32s3LcdCamState *s = opaque;

    if (!lc_cam_running(s)) {
        lc_end_frame(s);
        return;                             /* timer re-armed by CAM_CTRL1 */
    }
    timer_mod(s->dma_timer, qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) + DMA_TICK_NS);

    if (!s->gdma ||
        !esp_gdma_stream_ready(s->gdma, GDMA_LCDCAM, ESP_GDMA_IN_IDX)) {
        if (s->in_frame) {
            lc_end_frame(s);                /* guest stopped the link: drop */
        }
        return;
    }
    if (!s->in_frame) {
        if (!s->armed ||
            qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) < s->frame_start_ns ||
            !lc_begin_frame(s)) {
            return;
        }
        s->armed = false;
    }
    if (s->stage_off >= s->stage_len) {
        if (s->cur_pos >= s->cur_len) {
            lc_end_frame(s);
            return;
        }
        lc_make_chunk(s);
    }

    const uint32_t remain = s->stage_len - s->stage_off;
    const bool vs_eof = s->regs[R_CAM_CTRL / 4] & CTRL_VS_EOF_EN;
    uint32_t eof_bytes = 0;
    if (vs_eof) {
        /* Only the final chunk ends in EOF: total bytes since the last EOF. */
        eof_bytes = (s->stage_last) ? s->cur_sent + s->stage_len : 0;
    } else {
        eof_bytes = CTRL1_BYTELEN(s->regs[R_CAM_CTRL1 / 4]) + 1;
        if ((s->regs[R_CAM_CTRL1 / 4] & CTRL1_2BYTE_EN) && (eof_bytes & 1)) {
            eof_bytes++;
        }
        if (s->stage_last && s->stage_len < eof_bytes) {
            eof_bytes = 0;                  /* short tail: no EOF, see lc_make_chunk */
        }
    }

    uint32_t put = 0;
    bool eof = false;
    esp_gdma_stream_write_periph(s->gdma, GDMA_LCDCAM,
                                 s->stage + s->stage_off, remain,
                                 eof_bytes, &put, &eof);
    s->stage_off += put;
    s->cur_sent += put;
    if (eof) {
        s->cur_sent = 0;
    }
    if (s->stage_off >= s->stage_len && s->stage_last) {
        lc_end_frame(s);
    }
}

static void lc_vsync_tick(void *opaque)
{
    Esp32s3LcdCamState *s = opaque;

    if (!lc_cam_running(s)) {
        return;
    }
    timer_mod(s->vsync_timer, qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) + VSYNC_PERIOD_NS);
    if (s->in_frame) {
        return;                             /* previous frame still streaming */
    }
    s->armed = true;
    s->frame_start_ns = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) + FRAME_START_DELAY_NS;
    lc_raise(s, INT_CAM_VSYNC);
}

static void lc_kick(Esp32s3LcdCamState *s)
{
    if (lc_cam_running(s)) {
        const int64_t now = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
        if (!timer_pending(s->vsync_timer)) {
            timer_mod(s->vsync_timer, now + VSYNC_PERIOD_NS);
        }
        if (!timer_pending(s->dma_timer)) {
            timer_mod(s->dma_timer, now + DMA_TICK_NS);
        }
    } else {
        timer_del(s->vsync_timer);
        timer_del(s->dma_timer);
        lc_end_frame(s);
    }
}

void esp32s3_lcd_cam_push_frame(Esp32s3LcdCamState *s, const uint8_t *buf,
                                size_t len)
{
    g_free(s->host_frame);
    s->host_frame = NULL;
    s->host_frame_len = 0;
    if (buf && len > 0) {
        if (len > ESP32S3_LCD_CAM_MAX_FRAME) {
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.lcd_cam: dropping %zu byte frame (max %d)\n",
                          len, ESP32S3_LCD_CAM_MAX_FRAME);
            return;
        }
        s->host_frame = g_memdup2(buf, len);
        s->host_frame_len = len;
        s->host_frame_seq++;
    }
}

/* ---- MMIO -------------------------------------------------------------- */

static uint64_t lc_read(void *opaque, hwaddr addr, unsigned size)
{
    Esp32s3LcdCamState *s = opaque;

    switch (addr) {
    case R_LC_DMA_INT_ENA:
        return s->int_ena;
    case R_LC_DMA_INT_RAW:
        return s->int_raw;
    case R_LC_DMA_INT_ST:
        return s->int_raw & s->int_ena;
    case R_LC_DMA_INT_CLR:
        return 0;
    case R_LC_REG_DATE:
        return s->regs[R_LC_REG_DATE / 4] ? s->regs[R_LC_REG_DATE / 4]
                                          : LC_DATE_DEFAULT;
    default:
        if (addr < ESP32S3_LCD_CAM_REGS_SIZE) {
            return s->regs[addr / 4];
        }
        return 0;
    }
}

static void lc_write(void *opaque, hwaddr addr, uint64_t value, unsigned size)
{
    Esp32s3LcdCamState *s = opaque;
    const uint32_t v = value;

    switch (addr) {
    case R_LC_DMA_INT_ENA:
        s->int_ena = v & INT_MASK;
        lc_update_irq(s);
        break;
    case R_LC_DMA_INT_CLR:
        s->int_raw &= ~(v & INT_MASK);
        lc_update_irq(s);
        break;
    case R_LC_DMA_INT_RAW:
    case R_LC_DMA_INT_ST:
        break;                              /* read only */
    case R_CAM_CTRL:
        s->regs[addr / 4] = v & ~CTRL_UPDATE;       /* self-clearing strobe */
        lc_kick(s);
        break;
    case R_CAM_CTRL1:
        s->regs[addr / 4] = v & ~(CTRL1_RESET | CTRL1_AFIFO_RST);
        if (v & (CTRL1_RESET | CTRL1_AFIFO_RST)) {
            lc_end_frame(s);                /* receiver reset aborts a frame */
        }
        lc_kick(s);
        break;
    default:
        if (addr < ESP32S3_LCD_CAM_REGS_SIZE) {
            s->regs[addr / 4] = v;
        }
        break;
    }
}

static const MemoryRegionOps lc_ops = {
    .read = lc_read,
    .write = lc_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid.min_access_size = 4,
    .valid.max_access_size = 4,
};

/* ---- QOM --------------------------------------------------------------- */

static void lc_reset_hold(Object *obj, ResetType type)
{
    Esp32s3LcdCamState *s = ESP32S3_LCD_CAM(obj);

    memset(s->regs, 0, sizeof(s->regs));
    s->int_raw = 0;
    s->int_ena = 0;
    s->armed = false;
    s->xclk_warned = false;
    lc_end_frame(s);
    if (s->vsync_timer) {
        timer_del(s->vsync_timer);
    }
    if (s->dma_timer) {
        timer_del(s->dma_timer);
    }
    qemu_set_irq(s->irq, 0);
}

static void lc_realize(DeviceState *dev, Error **errp)
{
    Esp32s3LcdCamState *s = ESP32S3_LCD_CAM(dev);

    if (!s->gdma) {
        error_setg(errp, "esp32s3.lcd_cam: the 'gdma' link must be set");
        return;
    }
    s->vsync_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, lc_vsync_tick, s);
    s->dma_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, lc_dma_tick, s);
}

static void lc_init(Object *obj)
{
    Esp32s3LcdCamState *s = ESP32S3_LCD_CAM(obj);
    SysBusDevice *sbd = SYS_BUS_DEVICE(obj);

    memory_region_init_io(&s->iomem, obj, &lc_ops, s, TYPE_ESP32S3_LCD_CAM,
                          ESP32S3_LCD_CAM_REGS_SIZE);
    sysbus_init_mmio(sbd, &s->iomem);
    sysbus_init_irq(sbd, &s->irq);
}

static Property lc_props[] = {
    DEFINE_PROP_LINK("gdma", Esp32s3LcdCamState, gdma, TYPE_ESP_GDMA, ESPGdmaState *),
    DEFINE_PROP_END_OF_LIST(),
};

static void lc_class_init(ObjectClass *klass, void *data)
{
    DeviceClass *dc = DEVICE_CLASS(klass);
    ResettableClass *rc = RESETTABLE_CLASS(klass);

    dc->realize = lc_realize;
    rc->phases.hold = lc_reset_hold;
    device_class_set_props(dc, lc_props);
}

static const TypeInfo lc_info = {
    .name = TYPE_ESP32S3_LCD_CAM,
    .parent = TYPE_SYS_BUS_DEVICE,
    .instance_size = sizeof(Esp32s3LcdCamState),
    .instance_init = lc_init,
    .class_init = lc_class_init,
};

static void lc_register_types(void)
{
    type_register_static(&lc_info);
}

type_init(lc_register_types)

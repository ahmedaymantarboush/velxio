/*
 * ESP32-S3 I2S0 / I2S1, standard (Philips) mode over GDMA.
 *
 * Velxio addition, GPL-2.0-or-later. Register layout from the ESP32-S3 TRM
 * (I2S chapter) and ESP-IDF components/soc/esp32s3/include/soc/i2s_reg.h.
 *
 * The peripheral runs on a virtual-clock timer. Each tick covers the guest
 * time since the last one:
 *   TX: pull that many frames from the GDMA OUT ring, hand them to the host
 *       (picsimlab_i2s_tx_event) as left-justified int32.
 *   RX: ask the host for that many frames (picsimlab_i2s_rx_pull), pack them
 *       into the FIFO word format and push them into the GDMA IN ring.
 * The BCLK/WS/SD pads need no work here: the host resolves them through the
 * GPIO matrix (the I2S signal ids are driven by whichever pads the firmware
 * routes them to).
 *
 * Not modelled: PDM, TDM, LCD/camera, slave mode, pad-level toggling.
 */

#include "qemu/osdep.h"
#include "qemu/log.h"
#include "qemu/module.h"
#include "qemu/timer.h"
#include "hw/hw.h"
#include "hw/irq.h"
#include "hw/qdev-properties.h"
#include "hw/misc/esp32s3_i2s.h"

#define I2S_TICK_NS       2000000LL      /* 2 ms of guest time per tick */
#define I2S_MAX_FRAMES    4096

enum {
    R_INT_RAW = 0x0C, R_INT_ST = 0x10, R_INT_ENA = 0x14, R_INT_CLR = 0x18,
    R_RX_CONF = 0x20, R_TX_CONF = 0x24, R_RX_CONF1 = 0x28, R_TX_CONF1 = 0x2C,
    R_RX_CLKM_CONF = 0x30, R_TX_CLKM_CONF = 0x34,
    R_RX_CLKM_DIV = 0x38, R_TX_CLKM_DIV = 0x3C,
    R_STATE = 0x6C, R_DATE = 0x80,
};

/* *_CONF bits (RX and TX share the low layout) */
#define CONF_RESET        (1u << 0)
#define CONF_FIFO_RESET   (1u << 1)
#define CONF_START        (1u << 2)
#define CONF_SLAVE        (1u << 3)
#define CONF_MONO         (1u << 5)
#define CONF_UPDATE       (1u << 8)
#define CONF_24_FILL      (1u << 16)
#define CONF_PDM          (1u << 20)
#define CONF_TDM          (1u << 19)

extern void (*picsimlab_i2s_tx_event)(uint8_t port, uint8_t bits, uint8_t channels,
                                      uint32_t rate, const int32_t *data, int nframes);
extern int (*picsimlab_i2s_rx_pull)(uint8_t port, uint8_t bits, uint8_t channels,
                                    uint32_t rate, int32_t *out, int nframes);

typedef struct {
    bool active;
    uint32_t rate;
    uint32_t bits;      /* data bits per sample, 8..32 */
    uint32_t bytes;     /* FIFO bytes per sample */
    uint32_t channels;  /* 1 (mono) or 2 */
    bool fill24;
} I2sFmt;

static bool i2s_fmt(Esp32s3I2sState *s, bool tx, I2sFmt *f)
{
    const uint32_t conf  = s->regs[(tx ? R_TX_CONF : R_RX_CONF) / 4];
    const uint32_t conf1 = s->regs[(tx ? R_TX_CONF1 : R_RX_CONF1) / 4];
    const uint32_t clkm  = s->regs[(tx ? R_TX_CLKM_CONF : R_RX_CLKM_CONF) / 4];
    const uint32_t divc  = s->regs[(tx ? R_TX_CLKM_DIV : R_RX_CLKM_DIV) / 4];

    if (!(conf & CONF_START) || (conf & (CONF_SLAVE | CONF_PDM))) {
        return false;
    }
    static const double src_hz[4] = { 40e6, 240e6, 160e6, 160e6 };
    double mclk_div = clkm & 0xFF;
    if (mclk_div == 0) {
        mclk_div = 256;
    }
    const uint32_t x = (divc >> 18) & 0x1FF, z = divc & 0x1FF;
    const uint32_t yn1 = (divc >> 27) & 1;
    if (z) {
        /* f_mclk = f_src / (div_num + b/a), b/a = (2x + yn1) / (2z + yn1) */
        mclk_div += (double)(2 * x + yn1) / (double)(2 * z + yn1);
    }
    /* The BCK divider register holds divider-1: IDF programs 7 for a /8. */
    double bck_div = ((conf1 >> 7) & 0x3F) + 1;
    if (bck_div < 2) {
        bck_div = 2;
    }
    const double half = ((conf1 >> 18) & 0x3F) + 1;
    const double rate = src_hz[(clkm >> 27) & 3] / mclk_div / bck_div / (2 * half);
    f->rate = (uint32_t)(rate + 0.5);
    f->bits = ((conf1 >> 13) & 0x1F) + 1;
    f->fill24 = !!(conf & CONF_24_FILL);
    f->channels = (conf & CONF_MONO) ? 1 : 2;
    if (f->bits <= 16) {
        f->bytes = 2;
    } else if (f->bits == 24 && !f->fill24) {
        f->bytes = 3;
    } else {
        f->bytes = 4;
    }
    f->active = f->rate >= 1000 && f->rate <= 400000;
    return f->active;
}

/* FIFO bytes -> left-justified int32 value (and back). 16: int16. 24 packed:
 * 3 bytes LE. 24 filled / 32: the 32-bit word, top-aligned (value = word >> (32 - bits)). */
static int32_t fifo_to_val(const uint8_t *p, const I2sFmt *f)
{
    if (f->bytes == 2) {
        return (int16_t)(p[0] | (p[1] << 8));
    }
    if (f->bytes == 3) {
        int32_t v = p[0] | (p[1] << 8) | (p[2] << 16);
        return (v << 8) >> 8;
    }
    int32_t w = (int32_t)(p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24));
    return f->bits < 32 ? w >> (32 - f->bits) : w;
}

static void val_to_fifo(int32_t v, uint8_t *p, const I2sFmt *f)
{
    if (f->bytes == 2) {
        p[0] = v; p[1] = v >> 8;
    } else if (f->bytes == 3) {
        p[0] = v; p[1] = v >> 8; p[2] = v >> 16;
    } else {
        uint32_t w = f->bits < 32 ? (uint32_t)v << (32 - f->bits) : (uint32_t)v;
        p[0] = w; p[1] = w >> 8; p[2] = w >> 16; p[3] = w >> 24;
    }
}

static void i2s_tick(void *opaque)
{
    Esp32s3I2sState *s = opaque;
    const int64_t now = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
    const double dt = (now - s->last_ns) / 1e9;
    s->last_ns = now;
    const GdmaPeripheral per = s->port ? GDMA_I2S1 : GDMA_I2S0;
    I2sFmt f;

    if (s->gdma && i2s_fmt(s, true, &f)) {
        s->tx_frac += f.rate * dt;
        uint32_t frames = MIN((uint32_t)s->tx_frac, I2S_MAX_FRAMES);
        s->tx_frac -= frames;
        if (frames) {
            const uint32_t fb = f.bytes * f.channels;
            uint8_t *raw = g_malloc0(frames * fb);
            const uint32_t got = esp_gdma_stream_out(s->gdma, per, raw, frames * fb);
            const uint32_t gf = got / fb;
            if (gf) {
                int32_t *vals = g_new(int32_t, gf * f.channels);
                for (uint32_t i = 0; i < gf * f.channels; i++) {
                    vals[i] = fifo_to_val(raw + i * f.bytes, &f);
                }
                if (picsimlab_i2s_tx_event) {
                    picsimlab_i2s_tx_event(s->port, f.bits, f.channels, f.rate, vals, gf);
                }
                g_free(vals);
            }
            g_free(raw);
        }
    }

    if (s->gdma && i2s_fmt(s, false, &f)) {
        s->rx_frac += f.rate * dt;
        uint32_t frames = MIN((uint32_t)s->rx_frac, I2S_MAX_FRAMES);
        s->rx_frac -= frames;
        if (frames) {
            int32_t *vals = g_new0(int32_t, frames * f.channels);
            if (picsimlab_i2s_rx_pull) {
                const int n = picsimlab_i2s_rx_pull(s->port, f.bits, f.channels, f.rate, vals, frames);
                (void)n;   /* short pulls read as 0: a floating SD line */
            }
            uint8_t *raw = g_malloc(frames * f.bytes * f.channels);
            for (uint32_t i = 0; i < frames * f.channels; i++) {
                val_to_fifo(vals[i], raw + i * f.bytes, &f);
            }
            esp_gdma_stream_in(s->gdma, per, raw, frames * f.bytes * f.channels);
            g_free(raw);
            g_free(vals);
        }
    }

    timer_mod(s->timer, now + I2S_TICK_NS);
}

static uint64_t i2s_read(void *opaque, hwaddr addr, unsigned size)
{
    Esp32s3I2sState *s = opaque;
    switch (addr) {
    case R_INT_RAW: return s->int_raw;
    case R_INT_ST:  return s->int_raw & s->int_ena;
    case R_INT_ENA: return s->int_ena;
    case R_STATE:   return (s->regs[R_TX_CONF / 4] & CONF_START) ? 0 : 1;   /* TX_IDLE */
    default:
        return addr / 4 < ESP32S3_I2S_REG_COUNT ? s->regs[addr / 4] : 0;
    }
}

static void i2s_write(void *opaque, hwaddr addr, uint64_t value, unsigned size)
{
    Esp32s3I2sState *s = opaque;
    uint32_t v = value;
    switch (addr) {
    case R_INT_CLR:
        s->int_raw &= ~v;
        break;
    case R_INT_RAW:
        s->int_raw |= v;
        break;
    case R_INT_ENA:
        s->int_ena = v;
        break;
    case R_RX_CONF:
    case R_TX_CONF:
        /* RESET / FIFO_RESET / UPDATE are pulses: they read back 0 and the
         * driver polls UPDATE until it clears. */
        s->regs[addr / 4] = v & ~(CONF_RESET | CONF_FIFO_RESET | CONF_UPDATE);
        if (v & CONF_RESET) {
            if (addr == R_TX_CONF) { s->tx_frac = 0; } else { s->rx_frac = 0; }
        }
        s->last_ns = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
        break;
    case R_STATE:
    case R_DATE:
        break;
    default:
        if (addr / 4 < ESP32S3_I2S_REG_COUNT) {
            s->regs[addr / 4] = v;
        }
        break;
    }
}

static const MemoryRegionOps i2s_ops = {
    .read = i2s_read,
    .write = i2s_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid.min_access_size = 4,
    .valid.max_access_size = 4,
};

static void i2s_reset(DeviceState *dev)
{
    Esp32s3I2sState *s = ESP32S3_I2S(dev);
    memset(s->regs, 0, sizeof(s->regs));
    s->int_raw = s->int_ena = 0;
    s->tx_frac = s->rx_frac = 0;
    s->regs[R_DATE / 4] = 0x02201230;
}

static void i2s_realize(DeviceState *dev, Error **errp)
{
    Esp32s3I2sState *s = ESP32S3_I2S(dev);
    memory_region_init_io(&s->iomem, OBJECT(s), &i2s_ops, s, TYPE_ESP32S3_I2S, 0x1000);
    sysbus_init_mmio(SYS_BUS_DEVICE(s), &s->iomem);
    sysbus_init_irq(SYS_BUS_DEVICE(s), &s->irq);
    s->timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, i2s_tick, s);
    s->last_ns = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
    timer_mod(s->timer, s->last_ns + I2S_TICK_NS);
}

static Property i2s_props[] = {
    DEFINE_PROP_UINT32("port", Esp32s3I2sState, port, 0),
    DEFINE_PROP_LINK("gdma", Esp32s3I2sState, gdma, TYPE_ESP_GDMA, ESPGdmaState *),
    DEFINE_PROP_END_OF_LIST(),
};

static void i2s_class_init(ObjectClass *klass, void *data)
{
    DeviceClass *dc = DEVICE_CLASS(klass);
    dc->realize = i2s_realize;
    device_class_set_legacy_reset(dc, i2s_reset);
    device_class_set_props(dc, i2s_props);
}

static const TypeInfo i2s_info = {
    .name = TYPE_ESP32S3_I2S,
    .parent = TYPE_SYS_BUS_DEVICE,
    .instance_size = sizeof(Esp32s3I2sState),
    .class_init = i2s_class_init,
};

static void i2s_register_types(void)
{
    type_register_static(&i2s_info);
}

type_init(i2s_register_types)

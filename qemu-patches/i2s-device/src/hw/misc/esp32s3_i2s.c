/*
 * ESP32-S3 I2S controller, standard mode, TX/RX over GDMA.
 *
 * Register map and field positions follow the ESP32-S3 TRM / ESP-IDF
 * soc/esp32s3/include/soc/i2s_reg.h. What is modelled:
 *   - INT_RAW/ST/ENA/CLR (RX_DONE, TX_DONE, RX_HUNG, TX_HUNG)
 *   - RX_CONF / TX_CONF: RESET, FIFO_RESET, UPDATE (self-clearing), START,
 *     MONO, SLAVE_MOD; every other bit is stored and read back
 *   - RX_CONF1 / TX_CONF1: BITS_MOD (data width), HALF_SAMPLE_BITS, BCK_DIV_NUM
 *   - RX/TX_CLKM_CONF + CLKM_DIV_CONF: source clock, integer + fractional
 *     divider -> MCLK -> BCLK -> sample rate
 *   - RXEOF_NUM: bytes per RX descriptor (IN_SUC_EOF / RX_DONE cadence)
 *   - a pacing timer at the sample rate that moves audio between the GDMA
 *     channel bound to this port (PERI_SEL 3 / 4) and the host hooks.
 * PDM, TDM (more than two slots), PCM compression and the LCD/camera modes are
 * not modelled; the registers read back what was written.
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
#include "hw/misc/esp32s3_i2s.h"

#define R_INT_RAW        0x0C
#define R_INT_ST         0x10
#define R_INT_ENA        0x14
#define R_INT_CLR        0x18
#define R_RX_CONF        0x20
#define R_TX_CONF        0x24
#define R_RX_CONF1       0x28
#define R_TX_CONF1       0x2C
#define R_RX_CLKM_CONF   0x30
#define R_TX_CLKM_CONF   0x34
#define R_RX_CLKM_DIV    0x38
#define R_TX_CLKM_DIV    0x3C
#define R_RXEOF_NUM      0x64
#define R_STATE          0x6C
#define R_DATE           0x80

#define INT_RX_DONE      BIT(0)
#define INT_TX_DONE      BIT(1)
#define INT_RX_HUNG      BIT(2)
#define INT_TX_HUNG      BIT(3)
#define INT_MASK         0xF

/* RX_CONF / TX_CONF (same positions for the bits used here) */
#define CONF_RESET       BIT(0)
#define CONF_FIFO_RESET  BIT(1)
#define CONF_START       BIT(2)
#define CONF_MONO        BIT(5)
#define CONF_UPDATE      BIT(8)

#define XTAL_HZ          40000000.0
#define PLL_D2_HZ        240000000.0
#define PLL_F160M_HZ     160000000.0

#define TICK_NS          5000000        /* 5 ms of virtual time */
#define DEFAULT_RATE     16000

static void i2s_update_irq(Esp32s3I2sState *s)
{
    qemu_set_irq(s->irq, (s->int_raw & s->int_ena) ? 1 : 0);
}

static void i2s_raise(Esp32s3I2sState *s, uint32_t bits)
{
    s->int_raw |= bits;
    i2s_update_irq(s);
}

/* ---- format decoding --------------------------------------------------- */

typedef struct {
    uint32_t rate;
    uint8_t  bits;       /* sample width, 8..32 */
    uint8_t  channels;   /* 1 (mono) or 2 */
    uint8_t  cont;       /* DMA container bytes per sample: 2 or 4 */
} I2sFmt;

static void i2s_decode(const Esp32s3I2sState *s, bool tx, I2sFmt *f)
{
    const uint32_t conf   = s->regs[(tx ? R_TX_CONF : R_RX_CONF) / 4];
    const uint32_t conf1  = s->regs[(tx ? R_TX_CONF1 : R_RX_CONF1) / 4];
    const uint32_t clkm   = s->regs[(tx ? R_TX_CLKM_CONF : R_RX_CLKM_CONF) / 4];
    const uint32_t div    = s->regs[(tx ? R_TX_CLKM_DIV : R_RX_CLKM_DIV) / 4];

    uint32_t bits = ((conf1 >> 13) & 0x1F) + 1;
    if (bits < 8) {
        bits = 8;
    }
    f->bits = MIN(bits, 32);
    f->channels = (conf & CONF_MONO) ? 1 : 2;
    /* ESP-IDF sizes DMA samples as ((bits + 15) / 16) * 2 bytes: 8 and 16 bit
     * data use 16-bit containers, 24 and 32 bit use 32-bit containers. */
    f->cont = (f->bits <= 16) ? 2 : 4;

    double src;
    switch ((clkm >> 27) & 3) {
    case 0:  src = XTAL_HZ; break;
    case 1:  src = PLL_D2_HZ; break;
    case 2:  src = PLL_F160M_HZ; break;
    default: src = 0; break;               /* external MCLK: unknown */
    }

    uint32_t n = clkm & 0xFF;
    if (n == 0) {
        n = 256;
    }
    const uint32_t z = div & 0x1FF;
    const uint32_t y = (div >> 9) & 0x1FF;
    const uint32_t x = (div >> 18) & 0x1FF;
    const bool yn1 = (div >> 27) & 1;
    double frac = 0;
    if (z) {
        const double den = (double) z * (x + 1) + y;
        const double num = yn1 ? den - z : z;
        frac = num / den;
    }
    const double mclk = src / ((double) n + frac);
    /* BCK_DIV_NUM holds the divider minus one (i2s_ll_*_set_bck_div_num). */
    const uint32_t bck_div = ((conf1 >> 7) & 0x3F) + 1;
    const uint32_t half = ((conf1 >> 18) & 0x3F) + 1;
    const double rate = mclk / bck_div / (2.0 * half);

    f->rate = (rate >= 1000.0 && rate <= 400000.0) ? (uint32_t) (rate + 0.5)
                                                    : DEFAULT_RATE;
}

/* DMA container (little endian, sample left-justified in it) <-> int32 plain */
static int32_t i2s_unpack(const uint8_t *p, const I2sFmt *f)
{
    int32_t v;
    if (f->cont == 2) {
        v = (int16_t) (p[0] | (p[1] << 8));
    } else {
        v = (int32_t) ((uint32_t) p[0] | ((uint32_t) p[1] << 8) |
                       ((uint32_t) p[2] << 16) | ((uint32_t) p[3] << 24));
    }
    return v >> (f->cont * 8 - f->bits);
}

static void i2s_pack(uint8_t *p, int32_t v, const I2sFmt *f)
{
    const uint32_t raw = (uint32_t) v << (f->cont * 8 - f->bits);
    p[0] = raw;
    p[1] = raw >> 8;
    if (f->cont == 4) {
        p[2] = raw >> 16;
        p[3] = raw >> 24;
    }
}

/* ---- pacing ------------------------------------------------------------ */

static uint32_t i2s_frames_due(double *resid, int64_t *last, uint32_t rate)
{
    const int64_t now = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
    double f = (double) rate * (double) (now - *last) / 1e9 + *resid;
    *last = now;
    if (f > ESP32S3_I2S_MAX_FRAMES) {
        f = ESP32S3_I2S_MAX_FRAMES;      /* clock jumped: do not burst */
    }
    const uint32_t n = (uint32_t) f;
    *resid = f - n;
    return n;
}

static GdmaPeripheral i2s_periph(const Esp32s3I2sState *s)
{
    return s->port ? GDMA_I2S1 : GDMA_I2S0;
}

static void i2s_tx_tick(void *opaque)
{
    Esp32s3I2sState *s = opaque;
    I2sFmt f;

    if (!s->tx_running) {
        return;
    }
    timer_mod(s->tx_timer, qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) + TICK_NS);

    i2s_decode(s, true, &f);
    const uint32_t bpf = (uint32_t) f.cont * f.channels;
    uint32_t frames = i2s_frames_due(&s->tx_resid, &s->tx_last_ns, f.rate);
    if (frames == 0 || !s->gdma) {
        return;
    }

    uint32_t got = 0;
    bool eof = false;
    esp_gdma_stream_read_periph(s->gdma, i2s_periph(s), s->dma_buf,
                                frames * bpf, &got, &eof);
    if (eof) {
        i2s_raise(s, INT_TX_DONE);
    }
    const uint32_t nframes = got / bpf;
    if (nframes == 0) {
        s->tx_resid = 0;                  /* underrun: no catch-up burst */
        return;
    }
    for (uint32_t i = 0; i < nframes * f.channels; i++) {
        s->pcm_buf[i] = i2s_unpack(s->dma_buf + (size_t) i * f.cont, &f);
    }
    if (picsimlab_i2s_tx_event) {
        picsimlab_i2s_tx_event(s->port, f.bits, f.channels, f.rate,
                               s->pcm_buf, nframes);
    }
}

static void i2s_rx_tick(void *opaque)
{
    Esp32s3I2sState *s = opaque;
    I2sFmt f;

    if (!s->rx_running) {
        return;
    }
    timer_mod(s->rx_timer, qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) + TICK_NS);

    i2s_decode(s, false, &f);
    const uint32_t bpf = (uint32_t) f.cont * f.channels;
    uint32_t frames = i2s_frames_due(&s->rx_resid, &s->rx_last_ns, f.rate);
    if (frames == 0 || !s->gdma) {
        return;
    }
    if (!esp_gdma_stream_ready(s->gdma, i2s_periph(s), ESP_GDMA_IN_IDX)) {
        return;                           /* no RX buffers queued: data lost */
    }

    int got = 0;
    if (picsimlab_i2s_rx_pull) {
        got = picsimlab_i2s_rx_pull(s->port, f.bits, f.channels, f.rate,
                                    s->pcm_buf, frames);
    }
    got = CLAMP(got, 0, (int) frames);
    memset(s->pcm_buf + (size_t) got * f.channels, 0,
           (size_t) (frames - got) * f.channels * sizeof(int32_t));

    for (uint32_t i = 0; i < frames * f.channels; i++) {
        i2s_pack(s->dma_buf + (size_t) i * f.cont, s->pcm_buf[i], &f);
    }
    uint32_t put = 0;
    bool eof = false;
    esp_gdma_stream_write_periph(s->gdma, i2s_periph(s), s->dma_buf,
                                 frames * bpf, s->regs[R_RXEOF_NUM / 4] & 0x3FFF,
                                 &put, &eof);
    if (eof) {
        i2s_raise(s, INT_RX_DONE);
    }
}

static void i2s_set_running(Esp32s3I2sState *s, bool tx, bool on)
{
    bool *running = tx ? &s->tx_running : &s->rx_running;
    QEMUTimer *t = tx ? s->tx_timer : s->rx_timer;

    if (on == *running) {
        return;
    }
    *running = on;
    if (on) {
        const int64_t now = qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL);
        if (tx) {
            s->tx_last_ns = now;
            s->tx_resid = 0;
        } else {
            s->rx_last_ns = now;
            s->rx_resid = 0;
        }
        timer_mod(t, now + TICK_NS);
    } else {
        timer_del(t);
    }
}

/* ---- MMIO -------------------------------------------------------------- */

static uint64_t i2s_read(void *opaque, hwaddr addr, unsigned size)
{
    Esp32s3I2sState *s = opaque;

    switch (addr) {
    case R_INT_RAW:
        return s->int_raw;
    case R_INT_ST:
        return s->int_raw & s->int_ena;
    case R_INT_ENA:
        return s->int_ena;
    case R_INT_CLR:
        return 0;
    case R_STATE:
        /* bit 0: TX idle (1 when stopped) */
        return s->tx_running ? 0 : 1;
    case R_DATE:
        return s->regs[R_DATE / 4] ? s->regs[R_DATE / 4] : 0x2012;
    default:
        if (addr < ESP32S3_I2S_REGS_SIZE) {
            return s->regs[addr / 4];
        }
        return 0;
    }
}

static void i2s_write(void *opaque, hwaddr addr, uint64_t value, unsigned size)
{
    Esp32s3I2sState *s = opaque;
    const uint32_t v = value;

    switch (addr) {
    case R_INT_RAW:
        break;                              /* read only */
    case R_INT_ST:
        break;
    case R_INT_ENA:
        s->int_ena = v & INT_MASK;
        i2s_update_irq(s);
        break;
    case R_INT_CLR:
        s->int_raw &= ~(v & INT_MASK);
        i2s_update_irq(s);
        break;
    case R_RX_CONF:
    case R_TX_CONF: {
        const bool tx = addr == R_TX_CONF;
        /* RESET, FIFO_RESET and UPDATE are self-clearing strobes. */
        s->regs[addr / 4] = v & ~(CONF_RESET | CONF_FIFO_RESET | CONF_UPDATE);
        if (v & CONF_RESET) {
            if (tx) {
                s->tx_resid = 0;
            } else {
                s->rx_resid = 0;
            }
        }
        i2s_set_running(s, tx, v & CONF_START);
        break;
    }
    default:
        if (addr < ESP32S3_I2S_REGS_SIZE) {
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

/* ---- QOM --------------------------------------------------------------- */

static void i2s_reset_hold(Object *obj, ResetType type)
{
    Esp32s3I2sState *s = ESP32S3_I2S(obj);

    memset(s->regs, 0, sizeof(s->regs));
    s->int_raw = 0;
    s->int_ena = 0;
    s->tx_running = false;
    s->rx_running = false;
    if (s->tx_timer) {
        timer_del(s->tx_timer);
    }
    if (s->rx_timer) {
        timer_del(s->rx_timer);
    }
    qemu_set_irq(s->irq, 0);
}

static void i2s_realize(DeviceState *dev, Error **errp)
{
    Esp32s3I2sState *s = ESP32S3_I2S(dev);

    if (s->port > 1) {
        error_setg(errp, "esp32s3.i2s: 'port' must be 0 or 1");
        return;
    }
    if (!s->gdma) {
        error_setg(errp, "esp32s3.i2s: the 'gdma' link must be set");
        return;
    }
    s->tx_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, i2s_tx_tick, s);
    s->rx_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, i2s_rx_tick, s);
}

static void i2s_init(Object *obj)
{
    Esp32s3I2sState *s = ESP32S3_I2S(obj);
    SysBusDevice *sbd = SYS_BUS_DEVICE(obj);

    memory_region_init_io(&s->iomem, obj, &i2s_ops, s, TYPE_ESP32S3_I2S,
                          ESP32S3_I2S_REGS_SIZE);
    sysbus_init_mmio(sbd, &s->iomem);
    sysbus_init_irq(sbd, &s->irq);
}

static Property i2s_props[] = {
    DEFINE_PROP_UINT8("port", Esp32s3I2sState, port, 0),
    DEFINE_PROP_LINK("gdma", Esp32s3I2sState, gdma, TYPE_ESP_GDMA, ESPGdmaState *),
    DEFINE_PROP_END_OF_LIST(),
};

static void i2s_class_init(ObjectClass *klass, void *data)
{
    DeviceClass *dc = DEVICE_CLASS(klass);
    ResettableClass *rc = RESETTABLE_CLASS(klass);

    dc->realize = i2s_realize;
    rc->phases.hold = i2s_reset_hold;
    device_class_set_props(dc, i2s_props);
}

static const TypeInfo i2s_info = {
    .name = TYPE_ESP32S3_I2S,
    .parent = TYPE_SYS_BUS_DEVICE,
    .instance_size = sizeof(Esp32s3I2sState),
    .instance_init = i2s_init,
    .class_init = i2s_class_init,
};

static void i2s_register_types(void)
{
    type_register_static(&i2s_info);
}

type_init(i2s_register_types)

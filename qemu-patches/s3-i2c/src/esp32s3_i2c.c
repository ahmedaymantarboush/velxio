/*
 * ESP32-S3 I2C master controller (two instances: I2C0, I2C1).
 *
 * Models the command-list master of the S3: COMD0..COMD7 (RSTART, WRITE,
 * READ, STOP, END), the 32-byte TX/RX FIFOs behind I2C_DATA_REG, the
 * NONFIFO RAM windows, the interrupt block (raw / ena / st / clr), the SCL
 * timing registers (used to give each transaction a bus time on the virtual
 * clock) and BUS_BUSY / RESP_REC status. The bus side is a QEMU I2CBus, so
 * any QEMU I2C slave, and the "picsimlab_i2c" host forwarder
 * (picsimlab_i2c_event), sees START / WRITE / READ / NACK / FINISH events.
 *
 * Pin routing (GPIO matrix signals I2CEXTn_SCL/SDA) lives in the GPIO model;
 * the host maps pads to a controller by reading it.
 *
 * Not modelled: slave mode, arbitration loss, clock stretching, SCL/SDA
 * timeouts, bus filters (the registers read back).
 *
 * GPL-2.0-or-later
 */
#include "qemu/osdep.h"
#include "qemu/log.h"
#include "qemu/module.h"
#include "qemu/timer.h"
#include "hw/irq.h"
#include "hw/sysbus.h"
#include "hw/resettable.h"
#include "hw/i2c/esp32s3_i2c.h"

/* register offsets (i2c_struct.h) */
#define R_SCL_LOW_PERIOD   0x00
#define R_CTR              0x04
#define R_SR               0x08
#define R_TO               0x0c
#define R_SLAVE_ADDR       0x10
#define R_FIFO_ST          0x14
#define R_FIFO_CONF        0x18
#define R_DATA             0x1c
#define R_INT_RAW          0x20
#define R_INT_CLR          0x24
#define R_INT_ENA          0x28
#define R_INT_ST           0x2c
#define R_SDA_HOLD         0x30
#define R_SDA_SAMPLE       0x34
#define R_SCL_HIGH_PERIOD  0x38
#define R_SCL_START_HOLD   0x40
#define R_SCL_RSTART_SETUP 0x44
#define R_SCL_STOP_HOLD    0x48
#define R_SCL_STOP_SETUP   0x4c
#define R_FILTER_CFG       0x50
#define R_CLK_CONF         0x54
#define R_COMD0            0x58
#define R_COMD7            0x74
#define R_SCL_ST_TO        0x78
#define R_SCL_MAIN_ST_TO   0x7c
#define R_SCL_SP_CONF      0x80
#define R_SCL_STRETCH_CONF 0x84
#define R_DATE             0xf8
#define R_TXRAM            0x100
#define R_RXRAM            0x180

/* I2C_CTR bits */
#define CTR_MS_MODE        (1u << 4)
#define CTR_TRANS_START    (1u << 5)
#define CTR_FSM_RST        (1u << 10)
#define CTR_CONF_UPGATE    (1u << 11)

/* I2C_FIFO_CONF bits */
#define FIFO_NONFIFO_EN    (1u << 10)
#define FIFO_RX_RST        (1u << 12)
#define FIFO_TX_RST        (1u << 13)

/* interrupt bits (same position in raw / clr / ena / st) */
#define INT_RXFIFO_WM      (1u << 0)
#define INT_TXFIFO_WM      (1u << 1)
#define INT_RXFIFO_OVF     (1u << 2)
#define INT_END_DETECT     (1u << 3)
#define INT_BYTE_TRANS     (1u << 4)
#define INT_MST_TXF_UDF    (1u << 6)
#define INT_TRANS_COMPLETE (1u << 7)
#define INT_TRANS_START    (1u << 9)
#define INT_NACK           (1u << 10)
#define INT_TXFIFO_OVF     (1u << 11)
#define INT_RXFIFO_UDF     (1u << 12)

/* command register fields */
#define CMD_BYTE_NUM(c)    ((c) & 0xff)
#define CMD_ACK_CHECK(c)   (((c) >> 8) & 1)
#define CMD_ACK_EXP(c)     (((c) >> 9) & 1)
#define CMD_ACK_VAL(c)     (((c) >> 10) & 1)
#define CMD_OPCODE(c)      (((c) >> 11) & 7)
#define CMD_DONE           (1u << 31)

enum {
    OP_WRITE = 1,
    OP_STOP = 2,
    OP_READ = 3,
    OP_END = 4,
    OP_RSTART = 6,
};

#define INT_MASK_ALL 0x1ffffu

static inline uint32_t *rg(Esp32S3I2CState *s, unsigned off)
{
    return &s->reg[off / 4];
}

static void fifo_reset(Esp32S3I2CFifo *f)
{
    f->rd = f->wr = f->cnt = 0;
}

static bool fifo_push(Esp32S3I2CFifo *f, uint8_t v)
{
    if (f->cnt >= ESP32S3_I2C_FIFO_LEN) {
        return false;
    }
    f->buf[f->wr] = v;
    f->wr = (f->wr + 1) % ESP32S3_I2C_FIFO_LEN;
    f->cnt++;
    return true;
}

static bool fifo_pop(Esp32S3I2CFifo *f, uint8_t *v)
{
    if (!f->cnt) {
        return false;
    }
    *v = f->buf[f->rd];
    f->rd = (f->rd + 1) % ESP32S3_I2C_FIFO_LEN;
    f->cnt--;
    return true;
}

#include <stdarg.h>
static void tfprintf(const char *fmt, ...)
{
    static FILE *f;
    va_list ap;
    if (!f) {
        f = fopen("/tmp/s3i2c.trace", "a");
        if (!f) { f = stderr; }
        setvbuf(f, NULL, _IOLBF, 0);
    }
    va_start(ap, fmt);
    vfprintf(f, fmt, ap);
    va_end(ap);
}

static int i2c_trace(void)
{
    static int v = -1;
    if (v < 0) {
        v = getenv("VELXIO_I2C_TRACE") ? 1 : 0;
    }
    return v;
}

static void update_irq(Esp32S3I2CState *s)
{
    if (i2c_trace()) {
        tfprintf("[s3i2c %p] irq=%d raw=%x ena=%x\n", s, !!(s->int_raw & s->int_ena), s->int_raw, s->int_ena);
    }
    qemu_set_irq(s->irq, !!(s->int_raw & s->int_ena));
}

static void raise_int(Esp32S3I2CState *s, uint32_t bits)
{
    if (i2c_trace()) {
        tfprintf("[s3i2c %p] raise 0x%x raw=0x%x ena=0x%x\n", s, bits, s->int_raw | bits, s->int_ena);
    }
    s->int_raw |= bits;
    update_irq(s);
}

static uint32_t get_status(Esp32S3I2CState *s)
{
    uint32_t v = 0;
    v |= s->last_nack ? 1u : 0;
    v |= s->busy ? (1u << 4) : 0;
    v |= ((uint32_t)s->rx.cnt & 0x3f) << 8;
    v |= ((uint32_t)s->tx.cnt & 0x3f) << 18;
    return v;
}

static uint32_t get_fifo_st(Esp32S3I2CState *s)
{
    return (s->rx.rd & 0x1f) | ((s->rx.wr & 0x1f) << 5) |
           ((s->tx.rd & 0x1f) << 10) | ((s->tx.wr & 0x1f) << 15);
}

/* ---- bus timing ---------------------------------------------------- */

/* nanoseconds per SCL period from SCL_LOW/HIGH_PERIOD and CLK_CONF */
static uint64_t scl_period_ns(Esp32S3I2CState *s)
{
    uint32_t low = *rg(s, R_SCL_LOW_PERIOD) & 0x1ff;
    uint32_t high = *rg(s, R_SCL_HIGH_PERIOD) & 0x1ff;
    uint32_t clk = *rg(s, R_CLK_CONF);
    uint32_t div_num = clk & 0xff;
    uint32_t div_a = (clk >> 8) & 0x3f;
    uint32_t div_b = (clk >> 14) & 0x3f;
    bool rc_fast = (clk >> 20) & 1;
    double sclk = rc_fast ? 17500000.0 : 40000000.0;
    double div = (double)div_num + 1.0 + (div_b ? (double)div_a / div_b : 0.0);
    double cycles = (double)(low + high);

    if (cycles < 2) {
        return 10000; /* registers not programmed yet: assume 100 kHz */
    }
    return (uint64_t)(cycles * div * 1e9 / sclk);
}

static uint64_t transaction_ns(Esp32S3I2CState *s)
{
    uint64_t bits = 0;

    for (int i = 0; i < ESP32S3_I2C_CMD_COUNT; i++) {
        uint32_t c = *rg(s, R_COMD0 + 4 * i);
        uint32_t op = CMD_OPCODE(c);
        bool end = false;
        switch (op) {
        case OP_WRITE:
        case OP_READ:
            bits += 9ull * CMD_BYTE_NUM(c);
            break;
        case OP_RSTART:
            bits += 2;
            break;
        case OP_STOP:
            bits += 2;
            end = true;
            break;
        case OP_END:
            end = true;
            break;
        default:
            end = true;
            break;
        }
        if (end) {
            break;
        }
    }
    bits += 2; /* start condition */
    return MAX(bits * scl_period_ns(s), 1000);
}

/* ---- transaction engine --------------------------------------------- */

static bool take_tx(Esp32S3I2CState *s, uint8_t *v)
{
    if (*rg(s, R_FIFO_CONF) & FIFO_NONFIFO_EN) {
        *v = s->txram[s->txram_ptr % ESP32S3_I2C_FIFO_LEN];
        s->txram_ptr++;
        return true;
    }
    return fifo_pop(&s->tx, v);
}

static void put_rx(Esp32S3I2CState *s, uint8_t v)
{
    if (*rg(s, R_FIFO_CONF) & FIFO_NONFIFO_EN) {
        s->rxram[s->rxram_ptr % ESP32S3_I2C_FIFO_LEN] = v;
        s->rxram_ptr++;
        return;
    }
    if (!fifo_push(&s->rx, v)) {
        raise_int(s, INT_RXFIFO_OVF);
    }
}

static void bus_close(Esp32S3I2CState *s)
{
    if (s->xfer_open) {
        i2c_end_transfer(s->bus);
        s->xfer_open = false;
    }
    s->pending_start = false;
}

/* run the command list; called when the bus time of the transaction is up */
static void run_commands(Esp32S3I2CState *s)
{
    bool stop = false;

    s->txram_ptr = 0;
    s->rxram_ptr = 0;

    for (int i = s->cmd_ptr; i < ESP32S3_I2C_CMD_COUNT && !stop; i++) {
        s->cmd_ptr = i;
        uint32_t *cr = rg(s, R_COMD0 + 4 * i);
        uint32_t c = *cr;
        uint32_t n = CMD_BYTE_NUM(c);
        bool done = true;

        switch (CMD_OPCODE(c)) {
        case OP_RSTART:
            s->pending_start = true;
            break;
        case OP_WRITE:
            for (uint32_t b = 0; b < n; b++) {
                uint8_t byte;
                int rv;

                if (!take_tx(s, &byte)) {
                    raise_int(s, INT_MST_TXF_UDF);
                    done = false;
                    stop = true;
                    bus_close(s);
                    break;
                }
                if (s->pending_start || !s->xfer_open) {
                    uint8_t addr = byte >> 1;
                    if (s->xfer_open && addr != s->cur_addr) {
                        bus_close(s);
                    }
                    rv = i2c_start_transfer(s->bus, addr, byte & 1);
                    s->xfer_open = (rv == 0);
                    s->pending_start = false;
                    s->cur_addr = addr;
                } else {
                    rv = i2c_send(s->bus, byte);
                }
                s->last_nack = (rv != 0);
                if (i2c_trace()) {
                    tfprintf("[s3i2c %p] wr byte=%02x rv=%d open=%d\n", s, byte, rv, s->xfer_open);
                }
                raise_int(s, INT_BYTE_TRANS);
                if (CMD_ACK_CHECK(c) && (rv != 0) != (bool)CMD_ACK_EXP(c)) {
                    raise_int(s, INT_NACK);
                    bus_close(s);
                    done = false;
                    stop = true;
                    break;
                }
            }
            break;
        case OP_READ:
            for (uint32_t b = 0; b < n; b++) {
                uint8_t byte = 0xff;
                if (s->xfer_open) {
                    byte = i2c_recv(s->bus);
                }
                put_rx(s, byte);
                raise_int(s, INT_BYTE_TRANS);
                if (b == n - 1 && CMD_ACK_VAL(c) && s->xfer_open) {
                    i2c_nack(s->bus);
                }
            }
            break;
        case OP_STOP:
            bus_close(s);
            s->cmd_ptr = 0;
            raise_int(s, INT_TRANS_COMPLETE);
            stop = true;
            break;
        case OP_END:
            s->cmd_ptr = 0;
            raise_int(s, INT_END_DETECT);
            stop = true;
            break;
        default:
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3_i2c: invalid opcode %u in COMD%d\n",
                          CMD_OPCODE(c), i);
            stop = true;
            done = false;
            break;
        }
        if (done) {
            *cr |= CMD_DONE;
        }
    }

    s->busy = false;
    {
        uint32_t fc = *rg(s, R_FIFO_CONF);
        if (s->rx.cnt > (fc & 0x1f)) {
            raise_int(s, INT_RXFIFO_WM);
        }
        if (s->tx.cnt <= ((fc >> 5) & 0x1f)) {
            raise_int(s, INT_TXFIFO_WM);
        }
    }
    update_irq(s);
}

static void timer_cb(void *opaque)
{
    run_commands(opaque);
}

static void start_transaction(Esp32S3I2CState *s)
{
    if (s->busy) {
        return;
    }
    if (!(*rg(s, R_CTR) & CTR_MS_MODE) && !s->slave_warned) {
        s->slave_warned = true;
        qemu_log_mask(LOG_UNIMP, "esp32s3_i2c: slave mode not implemented\n");
    }
    s->busy = true;
    if (i2c_trace()) {
        tfprintf("[s3i2c %p] start cmds %x %x %x %x txcnt=%d\n", s, *rg(s, R_COMD0), *rg(s, R_COMD0 + 4), *rg(s, R_COMD0 + 8), *rg(s, R_COMD0 + 12), s->tx.cnt);
    }
    raise_int(s, INT_TRANS_START);
    timer_mod(s->timer, qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL) +
                        transaction_ns(s));
}

static void fsm_reset(Esp32S3I2CState *s)
{
    timer_del(s->timer);
    s->busy = false;
    bus_close(s);
}

/* ---- MMIO ------------------------------------------------------------ */

static uint64_t i2c_read(void *opaque, hwaddr addr, unsigned size)
{
    Esp32S3I2CState *s = ESP32S3_I2C(opaque);
    uint8_t v;

    if (addr >= R_TXRAM && addr < R_TXRAM + 4 * ESP32S3_I2C_FIFO_LEN) {
        return s->txram[(addr - R_TXRAM) / 4];
    }
    if (addr >= R_RXRAM && addr < R_RXRAM + 4 * ESP32S3_I2C_FIFO_LEN) {
        return s->rxram[(addr - R_RXRAM) / 4];
    }
    if (i2c_trace() && (addr == R_INT_ST || addr == R_INT_RAW)) {
        tfprintf("[s3i2c %p] read %x raw=%x ena=%x ret=%x sz=%u\n", s, (unsigned)addr, s->int_raw, s->int_ena, addr == R_INT_ST ? (s->int_raw & s->int_ena) : s->int_raw, size);
    }
    switch (addr) {
    case R_SR:
        return get_status(s);
    case R_FIFO_ST:
        return get_fifo_st(s);
    case R_DATA:
        if (!fifo_pop(&s->rx, &v)) {
            raise_int(s, INT_RXFIFO_UDF);
            return 0;
        }
        return v;
    case R_INT_RAW:
        return s->int_raw;
    case R_INT_ENA:
        return s->int_ena;
    case R_INT_ST:
        return s->int_raw & s->int_ena;
    case R_INT_CLR:
        return 0;
    default:
        if (addr < 0x100 && !(addr & 3)) {
            return s->reg[addr / 4];
        }
        return 0;
    }
}

static void i2c_write(void *opaque, hwaddr addr, uint64_t val, unsigned size)
{
    Esp32S3I2CState *s = ESP32S3_I2C(opaque);
    uint32_t v = val;

    if (addr >= R_TXRAM && addr < R_TXRAM + 4 * ESP32S3_I2C_FIFO_LEN) {
        s->txram[(addr - R_TXRAM) / 4] = v;
        return;
    }
    if (addr >= R_RXRAM && addr < R_RXRAM + 4 * ESP32S3_I2C_FIFO_LEN) {
        return; /* RX RAM is read only */
    }
    if (i2c_trace() && addr >= R_COMD0 && addr <= R_COMD7) {
        tfprintf("[s3i2c %p] cmd%d=%x ptr=%d\n", s, (int)((addr - R_COMD0) / 4), v, s->cmd_ptr);
    }
    if (i2c_trace() && (addr == R_CTR || addr == R_INT_CLR || addr == R_INT_ENA)) {
        tfprintf("[s3i2c %p] write %x=%x\n", s, (unsigned)addr, v);
    }
    switch (addr) {
    case R_CTR:
        *rg(s, R_CTR) = v & ~(CTR_TRANS_START | CTR_FSM_RST | CTR_CONF_UPGATE);
        if (v & (CTR_FSM_RST | CTR_CONF_UPGATE)) {
            s->cmd_ptr = 0;
        }
        if (v & CTR_FSM_RST) {
            fsm_reset(s);
        }
        if (v & CTR_TRANS_START) {
            start_transaction(s);
        }
        break;
    case R_FIFO_CONF:
        *rg(s, R_FIFO_CONF) = v & ~(FIFO_RX_RST | FIFO_TX_RST);
        if (v & FIFO_RX_RST) {
            fifo_reset(&s->rx);
            s->rxram_ptr = 0;
        }
        if (v & FIFO_TX_RST) {
            fifo_reset(&s->tx);
            s->txram_ptr = 0;
        }
        break;
    case R_DATA:
        if (!fifo_push(&s->tx, v)) {
            raise_int(s, INT_TXFIFO_OVF);
        }
        break;
    case R_INT_CLR:
        s->int_raw &= ~v;
        update_irq(s);
        break;
    case R_INT_ENA:
        s->int_ena = v & INT_MASK_ALL;
        update_irq(s);
        break;
    case R_INT_RAW:
    case R_INT_ST:
    case R_SR:
    case R_FIFO_ST:
    case R_DATE:
        break;
    default:
        if (addr >= R_COMD0 && addr <= R_COMD7) {
            s->reg[addr / 4] = v & ~CMD_DONE;
        } else if (addr < 0x100 && !(addr & 3)) {
            s->reg[addr / 4] = v;
        }
        break;
    }
}

static const MemoryRegionOps i2c_ops = {
    .read = i2c_read,
    .write = i2c_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid = { .min_access_size = 1, .max_access_size = 4 },
    .impl = { .min_access_size = 4, .max_access_size = 4 },
};

/* ---- device ---------------------------------------------------------- */

static void i2c_reset_hold(Object *obj, ResetType type)
{
    Esp32S3I2CState *s = ESP32S3_I2C(obj);

    if (s->timer) {
        timer_del(s->timer);
    }
    if (s->bus) {
        bus_close(s);
    }
    memset(s->reg, 0, sizeof(s->reg));
    *rg(s, R_FIFO_CONF) = 0x408b;
    *rg(s, R_TO) = 0x10;
    *rg(s, R_SDA_SAMPLE) = 0;
    *rg(s, R_DATE) = 0x20070201;
    s->int_raw = 0;
    s->int_ena = 0;
    fifo_reset(&s->tx);
    fifo_reset(&s->rx);
    memset(s->txram, 0, sizeof(s->txram));
    memset(s->rxram, 0, sizeof(s->rxram));
    s->txram_ptr = s->rxram_ptr = 0;
    s->busy = false;
    s->xfer_open = false;
    s->pending_start = false;
    s->last_nack = false;
    s->cmd_ptr = 0;
    update_irq(s);
}

static void i2c_init(Object *obj)
{
    Esp32S3I2CState *s = ESP32S3_I2C(obj);
    SysBusDevice *sbd = SYS_BUS_DEVICE(obj);

    memory_region_init_io(&s->iomem, obj, &i2c_ops, s, TYPE_ESP32S3_I2C,
                          ESP32S3_I2C_MEM_SIZE);
    sysbus_init_mmio(sbd, &s->iomem);
    sysbus_init_irq(sbd, &s->irq);
    s->bus = i2c_init_bus(DEVICE(s), "i2c");
}

static void i2c_realize(DeviceState *dev, Error **errp)
{
    Esp32S3I2CState *s = ESP32S3_I2C(dev);

    s->timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, timer_cb, s);
}

static void i2c_class_init(ObjectClass *klass, void *data)
{
    DeviceClass *dc = DEVICE_CLASS(klass);
    ResettableClass *rc = RESETTABLE_CLASS(klass);

    dc->realize = i2c_realize;
    rc->phases.hold = i2c_reset_hold;
}

static const TypeInfo esp32s3_i2c_info = {
    .name = TYPE_ESP32S3_I2C,
    .parent = TYPE_SYS_BUS_DEVICE,
    .instance_size = sizeof(Esp32S3I2CState),
    .instance_init = i2c_init,
    .class_init = i2c_class_init,
};

static void esp32s3_i2c_register_types(void)
{
    type_register_static(&esp32s3_i2c_info);
}

type_init(esp32s3_i2c_register_types)

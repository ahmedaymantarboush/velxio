/*
 * ESP32-S3 I2C master controller (I2C0 @ 0x60013000, I2C1 @ 0x60027000)
 *
 * Copyright (c) 2026 Velxio
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms and conditions of the GNU General Public License,
 * version 2 or later.
 *
 * Command-based I2C peripheral of the ESP32-S3 (same generation as the C3
 * controller, full S3 register map): 8 command registers COMD0..7, TX/RX
 * FIFOs of 32 bytes, the NACK / END_DETECT / TRANS_COMPLETE / TIME_OUT
 * interrupt set, SCL timing and filter registers, UPGATE and FSM_RST.
 *
 * Host wiring: the machine attaches a "picsimlab_i2c" slave to each port's
 * bus, so every transaction reaches the Velxio worker through
 * picsimlab_i2c_event(bus, addr, event) with bus = port (0/1) and the
 * established event encoding: START_RECV=0, START_SEND=1, FINISH=3,
 * WRITE=5 (data in bits 15:8), READ=6. A slave that returns 0 ACKs, a
 * non-zero return on a START or a WRITE NACKs.
 *
 * Register and command semantics follow ESP-IDF's
 * components/soc/esp32s3/register/soc/i2c_reg.h,
 * components/soc/esp32s3/include/soc/i2c_struct.h and
 * components/hal/esp32s3/include/hal/i2c_ll.h, and the command-sequence
 * rules the new i2c_master driver (components/esp_driver_i2c/i2c_master.c)
 * depends on:
 *
 *  - COMD0..7 execute in order from the TRANS_START write; each executed
 *    command sets its DONE bit. Opcodes: RSTART=6, WRITE=1, READ=3, STOP=2,
 *    END=4; a command register with opcode 0 is unused and ends the list.
 *  - The first byte of a WRITE that follows a start is the address byte
 *    (BYTE_NUM counts it). ACK_CHECK_EN selects ACK checking against ACK_EXP.
 *  - A NACK sets NACK (bit 10) and SR.RESP_REC, releases the bus and drops
 *    the remaining commands: the driver then issues its own STOP. No
 *    TRANS_COMPLETE is raised for a NACKed transfer.
 *  - STOP ends the transfer: TRANS_COMPLETE (bit 7), BUS_BUSY cleared.
 *  - END raises END_DETECT (bit 3) and keeps the bus busy; the driver follows
 *    with an explicit STOP command.
 *  - READ bytes are already in the RX FIFO when the completion interrupt is
 *    raised, so the driver's receive ISR never pops an empty FIFO.
 */

#include "qemu/osdep.h"
#include "qemu/log.h"
#include "qemu/module.h"
#include "hw/irq.h"
#include "hw/qdev-properties.h"
#include "hw/sysbus.h"
#include "hw/i2c/i2c.h"
#include "qemu/fifo8.h"
#include "hw/misc/esp32s3_i2c.h"

/* Register offsets (i2c_reg.h, ESP32-S3) */
enum {
    I2C_SCL_LOW_PERIOD        = 0x00,
    I2C_CTR                   = 0x04,
    I2C_SR                    = 0x08,
    I2C_TO                    = 0x0c,
    I2C_SLAVE_ADDR            = 0x10,
    I2C_FIFO_ST               = 0x14,
    I2C_FIFO_CONF             = 0x18,
    I2C_DATA                  = 0x1c,
    I2C_INT_RAW               = 0x20,
    I2C_INT_CLR               = 0x24,
    I2C_INT_ENA               = 0x28,
    I2C_INT_STATUS            = 0x2c,
    I2C_SDA_HOLD              = 0x30,
    I2C_SDA_SAMPLE            = 0x34,
    I2C_SCL_HIGH_PERIOD       = 0x38,
    I2C_SCL_START_HOLD        = 0x40,
    I2C_SCL_RSTART_SETUP      = 0x44,
    I2C_SCL_STOP_HOLD         = 0x48,
    I2C_SCL_STOP_SETUP        = 0x4c,
    I2C_FILTER_CFG            = 0x50,
    I2C_CLK_CONF              = 0x54,
    I2C_COMD0                 = 0x58,
    I2C_SCL_ST_TIME_OUT       = 0x78,
    I2C_SCL_MAIN_ST_TIME_OUT  = 0x7c,
    I2C_SCL_SP_CONF           = 0x80,
    I2C_SCL_STRETCH_CONF      = 0x84,
    I2C_DATE                  = 0xf8,
    I2C_TXFIFO_START_ADDR     = 0x100,
    I2C_RXFIFO_START_ADDR     = 0x180,
};

/* I2C_CTR */
#define CTR_SDA_FORCE_OUT       (1u << 0)
#define CTR_SCL_FORCE_OUT       (1u << 1)
#define CTR_MS_MODE             (1u << 4)
#define CTR_TRANS_START         (1u << 5)
#define CTR_FSM_RST             (1u << 10)
#define CTR_CONF_UPGATE         (1u << 11)
#define CTR_DEFAULT             (CTR_SDA_FORCE_OUT | CTR_SCL_FORCE_OUT | \
                                 (1u << 3) | (1u << 9))

/* I2C_SR */
#define SR_RESP_REC             (1u << 0)
#define SR_BUS_BUSY             (1u << 4)
#define SR_RXFIFO_CNT_S         8
#define SR_TXFIFO_CNT_S         18

/* I2C_FIFO_CONF */
#define FIFO_CONF_NONFIFO_EN    (1u << 10)
#define FIFO_CONF_RX_FIFO_RST   (1u << 12)
#define FIFO_CONF_TX_FIFO_RST   (1u << 13)

/* Interrupt bits (i2c_reg.h, I2C_INT_RAW/CLR/ENA/STATUS) */
#define INT_RXFIFO_WM           (1u << 0)
#define INT_TXFIFO_WM           (1u << 1)
#define INT_RXFIFO_OVF          (1u << 2)
#define INT_END_DETECT          (1u << 3)
#define INT_BYTE_TRANS_DONE     (1u << 4)
#define INT_ARBITRATION_LOST    (1u << 5)
#define INT_MST_TXFIFO_UDF      (1u << 6)
#define INT_TRANS_COMPLETE      (1u << 7)
#define INT_TIME_OUT            (1u << 8)
#define INT_TRANS_START         (1u << 9)
#define INT_NACK                (1u << 10)
#define INT_TXFIFO_OVF          (1u << 11)
#define INT_RXFIFO_UDF          (1u << 12)
#define INT_SCL_ST_TO           (1u << 13)
#define INT_SCL_MAIN_ST_TO      (1u << 14)
#define INT_DET_START           (1u << 15)
#define INT_SLAVE_STRETCH       (1u << 16)
#define INT_GENERAL_CALL        (1u << 17)
#define INT_ALL_MASK            ((1u << 18) - 1)

/* I2C_COMDn */
#define COMD_BYTE_NUM_M         0x000000ffu
#define COMD_ACK_CHECK_EN       (1u << 8)
#define COMD_ACK_EXP            (1u << 9)
#define COMD_ACK_VAL            (1u << 10)
#define COMD_OPCODE_S           11
#define COMD_OPCODE_M           (7u << COMD_OPCODE_S)
#define COMD_DONE               (1u << 31)

/* Command opcodes (i2c_ll.h, I2C_LL_CMD_*) */
#define OPCODE_RSTART           6
#define OPCODE_WRITE            1
#define OPCODE_READ             3
#define OPCODE_STOP             2
#define OPCODE_END              4

static void esp32s3_i2c_update_irq(Esp32s3I2CState *s)
{
    qemu_set_irq(s->irq, !!(s->int_raw & s->int_ena));
}

static void esp32s3_i2c_release_bus(Esp32s3I2CState *s)
{
    if (s->trans_ongoing) {
        i2c_end_transfer(s->bus);
        s->trans_ongoing = false;
    }
}

/* NACK: report it, drop the bus and the rest of the command list. */
static void esp32s3_i2c_do_nack(Esp32s3I2CState *s, int cmd_idx)
{
    s->resp_rec = true;
    s->int_raw |= INT_NACK;
    s->bus_busy = false;
    esp32s3_i2c_release_bus(s);
    s->comd[cmd_idx] |= COMD_DONE;
    esp32s3_i2c_update_irq(s);
}

static void esp32s3_i2c_do_fsm_reset(Esp32s3I2CState *s)
{
    int i;

    esp32s3_i2c_release_bus(s);
    s->bus_busy = false;
    s->resp_rec = false;
    for (i = 0; i < ESP32S3_I2C_CMD_COUNT; i++) {
        s->comd[i] &= ~COMD_DONE;
    }
    esp32s3_i2c_update_irq(s);
}

static void esp32s3_i2c_exec_commands(Esp32s3I2CState *s)
{
    int i;

    for (i = 0; i < ESP32S3_I2C_CMD_COUNT; i++) {
        uint32_t cmd = s->comd[i];
        unsigned opcode = (cmd & COMD_OPCODE_M) >> COMD_OPCODE_S;
        unsigned byte_num = cmd & COMD_BYTE_NUM_M;
        bool ack_check = !!(cmd & COMD_ACK_CHECK_EN);
        bool ack_exp = !!(cmd & COMD_ACK_EXP);
        bool ack_val = !!(cmd & COMD_ACK_VAL);

        if (opcode == 0) {
            /* Unused command slot: the list ends here. */
            break;
        }

        switch (opcode) {
        case OPCODE_RSTART:
            esp32s3_i2c_release_bus(s);
            s->bus_busy = true;
            s->resp_rec = false;
            break;

        case OPCODE_WRITE:
            if (!s->trans_ongoing) {
                uint8_t addr_byte;
                int rv;

                if (fifo8_is_empty(&s->tx_fifo)) {
                    qemu_log_mask(LOG_GUEST_ERROR,
                                  "esp32s3.i2c[%u]: WRITE command with an "
                                  "empty TX FIFO\n", s->port);
                    s->int_raw |= INT_MST_TXFIFO_UDF;
                    esp32s3_i2c_update_irq(s);
                    return;
                }
                addr_byte = fifo8_pop(&s->tx_fifo);
                rv = i2c_start_transfer(s->bus, addr_byte >> 1,
                                        addr_byte & 1);
                if (rv) {
                    esp32s3_i2c_do_nack(s, i);
                    return;
                }
                s->trans_ongoing = true;
                s->bus_busy = true;
                s->resp_rec = false;
                if (byte_num) {
                    byte_num--;
                }
            }
            while (byte_num--) {
                uint8_t data;
                int rv;

                if (fifo8_is_empty(&s->tx_fifo)) {
                    qemu_log_mask(LOG_GUEST_ERROR,
                                  "esp32s3.i2c[%u]: WRITE command with an "
                                  "empty TX FIFO\n", s->port);
                    s->int_raw |= INT_MST_TXFIFO_UDF;
                    esp32s3_i2c_update_irq(s);
                    return;
                }
                data = fifo8_pop(&s->tx_fifo);
                rv = i2c_send(s->bus, data);
                if (ack_check && (rv != 0) != ack_exp) {
                    esp32s3_i2c_do_nack(s, i);
                    return;
                }
            }
            break;

        case OPCODE_READ:
            while (byte_num--) {
                uint8_t data = i2c_recv(s->bus);

                if (fifo8_num_free(&s->rx_fifo) == 0) {
                    qemu_log_mask(LOG_GUEST_ERROR,
                                  "esp32s3.i2c[%u]: RX FIFO overflow\n",
                                  s->port);
                    s->int_raw |= INT_RXFIFO_OVF;
                } else {
                    fifo8_push(&s->rx_fifo, data);
                }
            }
            (void)ack_val;
            break;

        case OPCODE_STOP:
            esp32s3_i2c_release_bus(s);
            s->bus_busy = false;
            s->comd[i] |= COMD_DONE;
            s->int_raw |= INT_TRANS_COMPLETE;
            esp32s3_i2c_update_irq(s);
            return;

        case OPCODE_END:
            s->comd[i] |= COMD_DONE;
            s->int_raw |= INT_END_DETECT;
            esp32s3_i2c_update_irq(s);
            return;

        default:
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.i2c[%u]: invalid command opcode %u in "
                          "COMD%d\n", s->port, opcode, i);
            return;
        }

        s->comd[i] |= COMD_DONE;
    }

    esp32s3_i2c_update_irq(s);
}

static uint32_t esp32s3_i2c_get_fifo_st(Esp32s3I2CState *s)
{
    uint32_t v = 0;
    unsigned rx_cnt = fifo8_num_used(&s->rx_fifo);
    unsigned tx_cnt = fifo8_num_used(&s->tx_fifo);

    v |= (0u & 0x1f) << 0;                    /* RXFIFO_RADDR */
    v |= ((rx_cnt & 0x1f) << 5);              /* RXFIFO_WADDR */
    v |= ((0u & 0x1f) << 10);                 /* TXFIFO_RADDR */
    v |= ((tx_cnt & 0x1f) << 15);             /* TXFIFO_WADDR */
    v |= ((rx_cnt & 0x3f) << 20);             /* SLAVE_RXFIFO_CNT */
    return v;
}

static uint64_t esp32s3_i2c_read(void *opaque, hwaddr addr, unsigned size)
{
    Esp32s3I2CState *s = ESP32S3_I2C(opaque);

    /* FIFO windows: 0x100..0x17f is the TX FIFO (write only), 0x180..0x1ff
     * is the RX FIFO (read only). */
    if (addr >= I2C_TXFIFO_START_ADDR && addr < I2C_RXFIFO_START_ADDR) {
        return 0;
    }
    if (addr >= I2C_RXFIFO_START_ADDR &&
        addr < I2C_RXFIFO_START_ADDR + ESP32S3_I2C_FIFO_LEN * 4) {
        if (fifo8_is_empty(&s->rx_fifo)) {
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.i2c[%u]: RX FIFO read while empty\n",
                          s->port);
            return 0;
        }
        return fifo8_pop(&s->rx_fifo);
    }

    switch (addr) {
    case I2C_CTR:
        return s->regs[I2C_CTR / 4] &
               ~(CTR_TRANS_START | CTR_FSM_RST | CTR_CONF_UPGATE);
    case I2C_SR:
        return (s->resp_rec ? SR_RESP_REC : 0) |
               (s->bus_busy ? SR_BUS_BUSY : 0) |
               ((fifo8_num_used(&s->rx_fifo) & 0x3f) << SR_RXFIFO_CNT_S) |
               ((fifo8_num_used(&s->tx_fifo) & 0x3f) << SR_TXFIFO_CNT_S);
    case I2C_FIFO_ST:
        return esp32s3_i2c_get_fifo_st(s);
    case I2C_DATA:
        if (fifo8_is_empty(&s->rx_fifo)) {
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.i2c[%u]: DATA read while the RX FIFO is "
                          "empty\n", s->port);
            return 0;
        }
        return fifo8_pop(&s->rx_fifo);
    case I2C_INT_RAW:
        return s->int_raw;
    case I2C_INT_CLR:
        return 0;
    case I2C_INT_ENA:
        return s->int_ena;
    case I2C_INT_STATUS:
        return s->int_raw & s->int_ena;
    case I2C_DATE:
        return 0x02102300;
    default:
        break;
    }

    if (addr >= I2C_COMD0 &&
        addr < I2C_COMD0 + ESP32S3_I2C_CMD_COUNT * 4) {
        return s->comd[(addr - I2C_COMD0) / 4];
    }
    if (addr < ESP32S3_I2C_MEM_SIZE) {
        return s->regs[addr / 4];
    }
    return 0;
}

static void esp32s3_i2c_write(void *opaque, hwaddr addr, uint64_t value,
                              unsigned size)
{
    Esp32s3I2CState *s = ESP32S3_I2C(opaque);

    if (addr >= I2C_TXFIFO_START_ADDR && addr < I2C_RXFIFO_START_ADDR) {
        if (fifo8_num_free(&s->tx_fifo) == 0) {
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.i2c[%u]: TX FIFO overflow\n", s->port);
            s->int_raw |= INT_TXFIFO_OVF;
            esp32s3_i2c_update_irq(s);
        } else {
            fifo8_push(&s->tx_fifo, value & 0xff);
        }
        return;
    }
    if (addr >= I2C_RXFIFO_START_ADDR &&
        addr < I2C_RXFIFO_START_ADDR + ESP32S3_I2C_FIFO_LEN * 4) {
        /* RX FIFO window is read only. */
        return;
    }

    switch (addr) {
    case I2C_CTR:
        s->regs[I2C_CTR / 4] = value &
                               ~(CTR_TRANS_START | CTR_FSM_RST |
                                 CTR_CONF_UPGATE);
        if (value & CTR_FSM_RST) {
            esp32s3_i2c_do_fsm_reset(s);
        }
        if (value & CTR_TRANS_START) {
            if (!(value & CTR_MS_MODE)) {
                if (!s->warned_slave_mode) {
                    s->warned_slave_mode = true;
                    qemu_log_mask(LOG_UNIMP,
                                  "esp32s3.i2c[%u]: slave mode is not "
                                  "implemented\n", s->port);
                }
                return;
            }
            esp32s3_i2c_exec_commands(s);
        }
        return;

    case I2C_FIFO_CONF:
        s->regs[I2C_FIFO_CONF / 4] = value &
                                     ~(FIFO_CONF_RX_FIFO_RST |
                                       FIFO_CONF_TX_FIFO_RST);
        if (value & FIFO_CONF_RX_FIFO_RST) {
            fifo8_reset(&s->rx_fifo);
        }
        if (value & FIFO_CONF_TX_FIFO_RST) {
            fifo8_reset(&s->tx_fifo);
        }
        if (value & FIFO_CONF_NONFIFO_EN) {
            qemu_log_mask(LOG_UNIMP,
                          "esp32s3.i2c[%u]: non-FIFO (APB) mode is not "
                          "implemented\n", s->port);
        }
        return;

    case I2C_DATA:
        if (fifo8_num_free(&s->tx_fifo) == 0) {
            qemu_log_mask(LOG_GUEST_ERROR,
                          "esp32s3.i2c[%u]: TX FIFO overflow\n", s->port);
            s->int_raw |= INT_TXFIFO_OVF;
            esp32s3_i2c_update_irq(s);
        } else {
            fifo8_push(&s->tx_fifo, value & 0xff);
        }
        return;

    case I2C_INT_RAW:
        /* Read-only; a write has no effect. */
        return;
    case I2C_INT_CLR:
        s->int_raw &= ~(value & INT_ALL_MASK);
        esp32s3_i2c_update_irq(s);
        return;
    case I2C_INT_ENA:
        s->int_ena = value & INT_ALL_MASK;
        esp32s3_i2c_update_irq(s);
        return;
    case I2C_INT_STATUS:
        return;
    default:
        break;
    }

    if (addr >= I2C_COMD0 &&
        addr < I2C_COMD0 + ESP32S3_I2C_CMD_COUNT * 4) {
        s->comd[(addr - I2C_COMD0) / 4] = value & ~COMD_DONE;
        return;
    }
    if (addr < ESP32S3_I2C_MEM_SIZE) {
        s->regs[addr / 4] = value;
    }
}

static const MemoryRegionOps esp32s3_i2c_ops = {
    .read = esp32s3_i2c_read,
    .write = esp32s3_i2c_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid = {
        .min_access_size = 1,
        .max_access_size = 4,
    },
};

static void esp32s3_i2c_reset(DeviceState *dev)
{
    Esp32s3I2CState *s = ESP32S3_I2C(dev);

    memset(s->regs, 0, sizeof(s->regs));
    memset(s->comd, 0, sizeof(s->comd));
    s->regs[I2C_CTR / 4] = CTR_DEFAULT;
    s->int_raw = 0;
    s->int_ena = 0;
    s->bus_busy = false;
    s->resp_rec = false;
    s->trans_ongoing = false;
    fifo8_reset(&s->tx_fifo);
    fifo8_reset(&s->rx_fifo);
}

static void esp32s3_i2c_init(Object *obj)
{
    Esp32s3I2CState *s = ESP32S3_I2C(obj);
    SysBusDevice *sbd = SYS_BUS_DEVICE(obj);

    memory_region_init_io(&s->iomem, obj, &esp32s3_i2c_ops, s,
                          TYPE_ESP32S3_I2C, ESP32S3_I2C_MEM_SIZE);
    sysbus_init_mmio(sbd, &s->iomem);
    sysbus_init_irq(sbd, &s->irq);

    s->bus = i2c_init_bus(DEVICE(s), "i2c");
    fifo8_create(&s->tx_fifo, ESP32S3_I2C_FIFO_LEN);
    fifo8_create(&s->rx_fifo, ESP32S3_I2C_FIFO_LEN);
}

static Property esp32s3_i2c_props[] = {
    DEFINE_PROP_UINT8("port", Esp32s3I2CState, port, 0),
    DEFINE_PROP_END_OF_LIST(),
};

static void esp32s3_i2c_class_init(ObjectClass *klass, void *data)
{
    DeviceClass *dc = DEVICE_CLASS(klass);

    dc->desc = "ESP32-S3 I2C master controller";
    device_class_set_props(dc, esp32s3_i2c_props);
    device_class_set_legacy_reset(dc, esp32s3_i2c_reset);
}

static const TypeInfo esp32s3_i2c_type_info = {
    .name = TYPE_ESP32S3_I2C,
    .parent = TYPE_SYS_BUS_DEVICE,
    .instance_size = sizeof(Esp32s3I2CState),
    .instance_init = esp32s3_i2c_init,
    .class_init = esp32s3_i2c_class_init,
};

static void esp32s3_i2c_register_types(void)
{
    type_register_static(&esp32s3_i2c_type_info);
}

type_init(esp32s3_i2c_register_types)

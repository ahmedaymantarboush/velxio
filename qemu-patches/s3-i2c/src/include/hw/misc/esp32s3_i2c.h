/*
 * ESP32-S3 I2C master controller
 *
 * Copyright (c) 2026 Velxio
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms and conditions of the GNU General Public License,
 * version 2 or later.
 */

#ifndef HW_MISC_ESP32S3_I2C_H
#define HW_MISC_ESP32S3_I2C_H

#include "hw/sysbus.h"
#include "hw/i2c/i2c.h"
#include "qemu/fifo8.h"

#define TYPE_ESP32S3_I2C "esp32s3.i2c"
OBJECT_DECLARE_SIMPLE_TYPE(Esp32s3I2CState, ESP32S3_I2C)

#define ESP32S3_I2C_MEM_SIZE    0x1000
#define ESP32S3_I2C_FIFO_LEN    32
#define ESP32S3_I2C_CMD_COUNT   8

struct Esp32s3I2CState {
    SysBusDevice parent_obj;

    MemoryRegion iomem;
    qemu_irq irq;
    I2CBus *bus;

    Fifo8 tx_fifo;
    Fifo8 rx_fifo;

    /* Plain read/write registers, indexed by offset / 4 (0x00 .. 0xfc). */
    uint32_t regs[ESP32S3_I2C_MEM_SIZE / 4];
    uint32_t comd[ESP32S3_I2C_CMD_COUNT];

    uint32_t int_raw;
    uint32_t int_ena;

    uint8_t port;           /* 0 = I2C0, 1 = I2C1: host bus number */
    bool bus_busy;          /* SR.BUS_BUSY */
    bool resp_rec;          /* SR.RESP_REC (last ACK bit seen: 1 = NACK) */
    bool trans_ongoing;     /* a QEMU i2c transfer is open on the bus */
    bool warned_slave_mode;
};

#endif /* HW_MISC_ESP32S3_I2C_H */

/*
 * ESP32-S3 I2C master controller (I2C0 @ 0x60013000, I2C1 @ 0x60027000).
 *
 * Register map and command set follow ESP-IDF soc/esp32s3/register/soc/
 * i2c_struct.h and hal/esp32s3/include/hal/i2c_ll.h.
 *
 * GPL-2.0-or-later
 */
#ifndef HW_I2C_ESP32S3_I2C_H
#define HW_I2C_ESP32S3_I2C_H

#include "hw/sysbus.h"
#include "hw/i2c/i2c.h"
#include "qemu/timer.h"

#define TYPE_ESP32S3_I2C "esp32s3.i2c"
OBJECT_DECLARE_SIMPLE_TYPE(Esp32S3I2CState, ESP32S3_I2C)

#define ESP32S3_I2C_MEM_SIZE   0x200
#define ESP32S3_I2C_FIFO_LEN   32
#define ESP32S3_I2C_CMD_COUNT  8

typedef struct Esp32S3I2CFifo {
    uint8_t buf[ESP32S3_I2C_FIFO_LEN];
    uint8_t rd;
    uint8_t wr;
    uint8_t cnt;
} Esp32S3I2CFifo;

struct Esp32S3I2CState {
    SysBusDevice parent_obj;

    MemoryRegion iomem;
    qemu_irq irq;
    I2CBus *bus;
    QEMUTimer *timer;

    /* plain read/write registers, indexed by offset / 4 */
    uint32_t reg[0x40];
    uint32_t int_raw;
    uint32_t int_ena;

    Esp32S3I2CFifo tx;
    Esp32S3I2CFifo rx;
    /* NONFIFO (APB RAM) mode windows at 0x100 (TX) and 0x180 (RX) */
    uint8_t txram[ESP32S3_I2C_FIFO_LEN];
    uint8_t rxram[ESP32S3_I2C_FIFO_LEN];
    uint8_t txram_ptr;
    uint8_t rxram_ptr;

    bool busy;          /* TRANS_START issued, transaction not yet finished */
    bool xfer_open;     /* an I2C transfer is open on the QEMU bus */
    bool pending_start; /* RSTART executed, next write byte is an address */
    bool last_nack;     /* I2C_STATUS.RESP_REC */
    uint8_t cur_addr;
    uint8_t cmd_ptr;    /* next command to execute; survives a NACK/underflow */
    bool slave_warned;
};

#endif

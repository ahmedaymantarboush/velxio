// ESP32-S3 I2C master fixture (new i2c_master driver). Prints one line per step:
//   I2CF_PROBE addr=0xNN ack=0|1     (i2c_master_probe)
//   I2CF_SCCB_* lines for an OV2640-style sensor at 0x30 (bank select 0xFF, ID regs 0x0A/0x0B)
//   I2CF_SH1106 cmd write at 0x3C (control byte 0x00, 0xAE then 0xAF)
//   I2CF_PN532 write GetFirmwareVersion frame to 0x24, then read 8 bytes (status byte first)
// Each line carries esp_err name so NACK / timeout is visible. Loops every 3 s.
#include <stdio.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2c_master.h"
#include "esp_err.h"

static i2c_master_bus_handle_t bus;

static i2c_master_dev_handle_t dev(uint8_t addr)
{
    i2c_master_dev_handle_t d;
    i2c_device_config_t c = { .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = addr,
                              .scl_speed_hz = CONFIG_I2CF_FREQ };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &c, &d));
    return d;
}

static void sccb_read(i2c_master_dev_handle_t d, uint8_t reg, const char *tag)
{
    uint8_t v = 0xEE;
    esp_err_t e1 = i2c_master_transmit(d, &reg, 1, 200);
    esp_err_t e2 = i2c_master_receive(d, &v, 1, 200);
    printf("I2CF_SCCB_READ %s reg=0x%02x val=0x%02x tx=%s rx=%s\n", tag, reg, v,
           esp_err_to_name(e1), esp_err_to_name(e2));
}

void app_main(void)
{
    i2c_master_bus_config_t bc = {
        .i2c_port = CONFIG_I2CF_PORT, .sda_io_num = CONFIG_I2CF_SDA, .scl_io_num = CONFIG_I2CF_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7, .flags.enable_internal_pullup = true,
    };
    ESP_ERROR_CHECK(i2c_new_master_bus(&bc, &bus));
    printf("I2CF_START port=%d sda=%d scl=%d freq=%d\n", CONFIG_I2CF_PORT, CONFIG_I2CF_SDA,
           CONFIG_I2CF_SCL, CONFIG_I2CF_FREQ);

    i2c_master_dev_handle_t cam = dev(0x30), oled = dev(0x3C), nfc = dev(0x24);
    for (int loop = 0;; loop++) {
        static const uint8_t addrs[] = { 0x30, 0x3C, 0x24, 0x50 };
        for (int i = 0; i < 4; i++) {
            esp_err_t e = i2c_master_probe(bus, addrs[i], 200);
            printf("I2CF_PROBE addr=0x%02x ack=%d err=%s\n", addrs[i], e == ESP_OK, esp_err_to_name(e));
        }

        // OV2640-style SCCB: select sensor bank (0xFF = 0x01), read PIDH/PIDL, write+readback a register.
        uint8_t w[2] = { 0xFF, 0x01 };
        printf("I2CF_SCCB_WRITE reg=0xff val=0x01 err=%s\n", esp_err_to_name(i2c_master_transmit(cam, w, 2, 200)));
        sccb_read(cam, 0x0A, "PIDH");   // expect 0x26 on an OV2640
        sccb_read(cam, 0x0B, "PIDL");   // expect 0x42
        uint8_t w2[2] = { 0x12, 0x40 };
        printf("I2CF_SCCB_WRITE reg=0x12 val=0x40 err=%s\n", esp_err_to_name(i2c_master_transmit(cam, w2, 2, 200)));
        sccb_read(cam, 0x12, "COM7");
        uint8_t rb = 0xEE, r10 = 0x0A;
        esp_err_t e = i2c_master_transmit_receive(cam, &r10, 1, &rb, 1, 200);
        printf("I2CF_SCCB_TXRX reg=0x0a val=0x%02x err=%s\n", rb, esp_err_to_name(e));

        // SH1106: control byte 0x00 (command stream), then display off / on.
        uint8_t o1[2] = { 0x00, 0xAE }, o2[2] = { 0x00, 0xAF };
        esp_err_t a = i2c_master_transmit(oled, o1, 2, 200), b = i2c_master_transmit(oled, o2, 2, 200);
        printf("I2CF_SH1106 cmd AE=%s AF=%s\n", esp_err_to_name(a), esp_err_to_name(b));

        // PN532 GetFirmwareVersion frame, then read 8 bytes (status, then ACK frame).
        uint8_t f[] = { 0x00, 0x00, 0xFF, 0x02, 0xFE, 0xD4, 0x02, 0x2A, 0x00 };
        uint8_t rx[8] = { 0 };
        a = i2c_master_transmit(nfc, f, sizeof f, 200);
        vTaskDelay(pdMS_TO_TICKS(20));
        b = i2c_master_receive(nfc, rx, sizeof rx, 200);
        printf("I2CF_PN532 tx=%s rx=%s bytes=%02x %02x %02x %02x %02x %02x %02x %02x\n", esp_err_to_name(a),
               esp_err_to_name(b), rx[0], rx[1], rx[2], rx[3], rx[4], rx[5], rx[6], rx[7]);
        // Write then read with a repeated START on a device that ACKs (SH1106 status read).
        uint8_t sr = 0x00, sv = 0xEE;
        esp_err_t t = i2c_master_transmit_receive(oled, &sr, 1, &sv, 1, 200);
        printf("I2CF_OLED_TXRX val=0x%02x err=%s\n", sv, esp_err_to_name(t));
        vTaskDelay(pdMS_TO_TICKS(3000));
    }
}

// SH1106 128x64 on I2C 0x3C (new i2c_master driver). Raw command init (datasheet), then draws a known
// pattern: page p, column c holds byte (c ^ (p*0x11)) for the 128 visible columns (SH1106 has a 132-col RAM,
// visible window starts at column 2). Prints SH1106_* lines on UART0.
#include <stdio.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2c_master.h"
#include "esp_err.h"

static i2c_master_dev_handle_t oled;
static int errs;

static void cmd(uint8_t c)
{
    uint8_t b[2] = { 0x00, c };
    esp_err_t e = i2c_master_transmit(oled, b, 2, 200);
    if (e != ESP_OK) { errs++; printf("SH1106_CMD_FAIL c=0x%02x err=%s\n", c, esp_err_to_name(e)); }
}

static void data(const uint8_t *d, size_t n)
{
    uint8_t b[1 + 128];
    b[0] = 0x40;
    memcpy(b + 1, d, n);
    esp_err_t e = i2c_master_transmit(oled, b, n + 1, 500);
    if (e != ESP_OK) { errs++; printf("SH1106_DATA_FAIL err=%s\n", esp_err_to_name(e)); }
}

void app_main(void)
{
    i2c_master_bus_handle_t bus;
    i2c_master_bus_config_t bc = {
        .i2c_port = CONFIG_I2CF_PORT, .sda_io_num = CONFIG_I2CF_SDA, .scl_io_num = CONFIG_I2CF_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7, .flags.enable_internal_pullup = true,
    };
    ESP_ERROR_CHECK(i2c_new_master_bus(&bc, &bus));
    i2c_device_config_t dc = { .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = 0x3C,
                               .scl_speed_hz = CONFIG_I2CF_FREQ };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &dc, &oled));
    printf("SH1106_START port=%d sda=%d scl=%d addr=0x3c\n", CONFIG_I2CF_PORT, CONFIG_I2CF_SDA, CONFIG_I2CF_SCL);
    esp_err_t pr = i2c_master_probe(bus, 0x3C, 200);
    printf("SH1106_PROBE ack=%d err=%s\n", pr == ESP_OK, esp_err_to_name(pr));

    static const uint8_t init[] = {
        0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0xAD, 0x8B, 0xA1, 0xC8,
        0xDA, 0x12, 0x81, 0x7F, 0xD9, 0x22, 0xDB, 0x35, 0xA4, 0xA6,
    };
    for (size_t i = 0; i < sizeof init; i++) cmd(init[i]);
    printf("SH1106_INIT sent=%d errs=%d\n", (int)sizeof init, errs);

    uint8_t row[128];
    for (int p = 0; p < 8; p++) {
        cmd(0xB0 | p); cmd(0x02); cmd(0x10);      // page, column low=2, high=0
        for (int c = 0; c < 128; c++) row[c] = (uint8_t)(c ^ (p * 0x11));
        data(row, 128);
    }
    cmd(0xAF);
    printf("SH1106_DRAW pages=8 cols=128 errs=%d pattern=c^(p*0x11) p0c0..7=", errs);
    for (int c = 0; c < 8; c++) printf("%02x ", c);
    printf("\n");
    for (int loop = 0;; loop++) {
        cmd(0xA7); vTaskDelay(pdMS_TO_TICKS(500)); cmd(0xA6);   // invert, normal
        printf("SH1106_ALIVE n=%d errs=%d\n", loop, errs);
        vTaskDelay(pdMS_TO_TICKS(1500));
    }
}

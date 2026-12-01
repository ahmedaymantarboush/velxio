// ESP32-S3 I2C master fixture: for each controller (I2C0 on 4/5, I2C1 on 8/9) probe a
// slave at 0x30 (OV2640 SCCB twin): select the sensor bank, read PID high/low, write a
// register, read it back, and probe an absent address (must NACK).
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2c.h"

static void run(int port, int sda, int scl)
{
    i2c_config_t c = { .mode = I2C_MODE_MASTER, .sda_io_num = sda, .scl_io_num = scl,
        .sda_pullup_en = 1, .scl_pullup_en = 1, .master.clk_speed = 100000 };
    ESP_ERROR_CHECK(i2c_param_config(port, &c));
    ESP_ERROR_CHECK(i2c_driver_install(port, I2C_MODE_MASTER, 0, 0, 0));
    uint8_t bank[2] = {0xFF, 0x01};
    esp_err_t e = i2c_master_write_to_device(port, 0x30, bank, 2, pdMS_TO_TICKS(500));
    printf("I2C%d bank_sel err=%d\n", port, e);
    uint8_t reg = 0x0A, v = 0xEE;
    e = i2c_master_write_read_device(port, 0x30, &reg, 1, &v, 1, pdMS_TO_TICKS(500));
    printf("I2C%d reg0A err=%d val=0x%02x\n", port, e, v);
    reg = 0x0B; v = 0xEE;
    e = i2c_master_write_read_device(port, 0x30, &reg, 1, &v, 1, pdMS_TO_TICKS(500));
    printf("I2C%d reg0B err=%d val=0x%02x\n", port, e, v);
    uint8_t w[2] = {0x45, 0x5A};
    e = i2c_master_write_to_device(port, 0x30, w, 2, pdMS_TO_TICKS(500));
    reg = 0x45; v = 0xEE;
    i2c_master_write_read_device(port, 0x30, &reg, 1, &v, 1, pdMS_TO_TICKS(500));
    printf("I2C%d wr45 err=%d readback=0x%02x\n", port, e, v);
    uint8_t d = 0;
    e = i2c_master_write_to_device(port, 0x31, &d, 1, pdMS_TO_TICKS(500));
    printf("I2C%d absent_0x31 err=%d (expect nonzero)\n", port, e);
    uint8_t burst[4] = {0};
    reg = 0x0A;
    e = i2c_master_write_read_device(port, 0x30, &reg, 1, burst, 4, pdMS_TO_TICKS(500));
    printf("I2C%d burst err=%d %02x %02x %02x %02x\n", port, e, burst[0], burst[1], burst[2], burst[3]);
}

void app_main(void)
{
    printf("I2C_PROBE_START\n");
    run(0, 4, 5);
    run(1, 8, 9);
    printf("I2C_PROBE_DONE\n");
    vTaskDelay(portMAX_DELAY);
}

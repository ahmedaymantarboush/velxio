// ESP32-S3 GPIO toggle fixture: one plain GPIO toggled with a known half period
// (esp_rom_delay_us) and one LEDC output at a known frequency and duty, so the
// simulator's edge timing can be compared with numbers computed by hand.
//
// Expected for the defaults: GPIO 4 high 1000 us, low 1000 us, period 2000 us,
// 500 Hz; GPIO 5 LEDC 1000 Hz, 25% duty = 250 us high. The delay is the ROM
// busy-wait, so the period also carries the loop overhead (a few us) - the test
// allows 5%.
#include <stdio.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "driver/gpio.h"
#include "driver/ledc.h"
#include "esp_err.h"
#include "esp_rom_sys.h"
#include "driver/i2c_master.h"
#include "freertos/task.h"

#define TOGGLE_GPIO   CONFIG_TOGGLE_GPIO
#define HALF_US       CONFIG_TOGGLE_HALF_US
#define LEDC_GPIO     CONFIG_LEDC_GPIO
#define LEDC_HZ       CONFIG_LEDC_HZ
#define LEDC_DUTY_PCT CONFIG_LEDC_DUTY_PCT

// I2C master on I2C0, 100 kHz, a 2-byte write to 0x3C every 500 ms. No slave is
// attached, so the address byte is NACKed: the pad waveform is START, 0x78 (0x3C<<1),
// NACK, STOP. The test measures SCL frequency and the START/STOP shape.
#define I2C_SDA_GPIO CONFIG_I2C_SDA_GPIO
#define I2C_SCL_GPIO CONFIG_I2C_SCL_GPIO
static void i2c_task(void *arg)
{
    i2c_master_bus_config_t bc = {
        .i2c_port = I2C_NUM_0, .sda_io_num = I2C_SDA_GPIO, .scl_io_num = I2C_SCL_GPIO,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7, .flags.enable_internal_pullup = true,
    };
    i2c_master_bus_handle_t bus;
    ESP_ERROR_CHECK(i2c_new_master_bus(&bc, &bus));
    i2c_device_config_t dc = { .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = 0x3C, .scl_speed_hz = 100000 };
    i2c_master_dev_handle_t dev;
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &dc, &dev));
    printf("I2C_START sda=%d scl=%d hz=100000 addr=0x3C\n", I2C_SDA_GPIO, I2C_SCL_GPIO);
    for (;;) {
        uint8_t d[2] = { 0xA5, 0x5A };
        esp_err_t r = i2c_master_transmit(dev, d, 2, 100);
        printf("I2C_TX r=%d\n", (int)r);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

void app_main(void)
{
    xTaskCreate(i2c_task, "i2c", 4096, NULL, 5, NULL);
    gpio_config_t io = {
        .pin_bit_mask = 1ULL << TOGGLE_GPIO,
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&io));

    ledc_timer_config_t t = {
        .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_TIMER_10_BIT,
        .timer_num = LEDC_TIMER_0, .freq_hz = LEDC_HZ, .clk_cfg = LEDC_AUTO_CLK,
    };
    ESP_ERROR_CHECK(ledc_timer_config(&t));
    ledc_channel_config_t c = {
        .gpio_num = LEDC_GPIO, .speed_mode = LEDC_LOW_SPEED_MODE, .channel = LEDC_CHANNEL_0,
        .timer_sel = LEDC_TIMER_0, .duty = 0, .hpoint = 0,
    };
    ESP_ERROR_CHECK(ledc_channel_config(&c));
    ESP_ERROR_CHECK(ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0, (LEDC_DUTY_PCT * 1024) / 100));
    ESP_ERROR_CHECK(ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0));

    printf("GPIO_TOGGLE_START pin=%d half_us=%d period_us=%d hz=%d ledc_gpio=%d ledc_hz=%d ledc_duty_pct=%d\n",
           TOGGLE_GPIO, HALF_US, 2 * HALF_US, 1000000 / (2 * HALF_US),
           LEDC_GPIO, LEDC_HZ, LEDC_DUTY_PCT);

    int level = 0;
    for (;;) {
        level ^= 1;
        gpio_set_level(TOGGLE_GPIO, level);
        esp_rom_delay_us(HALF_US);
    }
}

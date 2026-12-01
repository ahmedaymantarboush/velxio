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

#define TOGGLE_GPIO   CONFIG_TOGGLE_GPIO
#define HALF_US       CONFIG_TOGGLE_HALF_US
#define LEDC_GPIO     CONFIG_LEDC_GPIO
#define LEDC_HZ       CONFIG_LEDC_HZ
#define LEDC_DUTY_PCT CONFIG_LEDC_DUTY_PCT

void app_main(void)
{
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

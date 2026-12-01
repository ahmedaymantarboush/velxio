// LEDC PWM motor driver fixture: one GPIO, 20 kHz, 10-bit. Sweeps duty 0/25/50/75/100 % (holds each),
// prints "STEP n duty=<raw>/1023 (<pct>%)" on UART0 in a loop.
#include <stdio.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/ledc.h"
#include "esp_err.h"

void app_main(void)
{
    ledc_timer_config_t t = {
        .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_TIMER_10_BIT,
        .timer_num = LEDC_TIMER_0, .freq_hz = CONFIG_MOTOR_FREQ_HZ, .clk_cfg = LEDC_AUTO_CLK,
    };
    ESP_ERROR_CHECK(ledc_timer_config(&t));
    ledc_channel_config_t c = {
        .gpio_num = CONFIG_MOTOR_GPIO, .speed_mode = LEDC_LOW_SPEED_MODE, .channel = LEDC_CHANNEL_0,
        .timer_sel = LEDC_TIMER_0, .duty = 0, .hpoint = 0,
    };
    ESP_ERROR_CHECK(ledc_channel_config(&c));
    printf("LEDC_MOTOR_START gpio=%d freq=%d res=10\n", CONFIG_MOTOR_GPIO, CONFIG_MOTOR_FREQ_HZ);
    const int pct[] = { 0, 25, 50, 75, 100 };
    int n = 0;
    for (;;) {
        for (int i = 0; i < 5; i++) {
            uint32_t duty = pct[i] == 100 ? 1023 : (uint32_t)(pct[i] * 1024 / 100);
            ESP_ERROR_CHECK(ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0, duty));
            ESP_ERROR_CHECK(ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0));
            printf("STEP %d duty=%u/1023 (%d%%)\n", n++, (unsigned)duty, pct[i]);
            vTaskDelay(pdMS_TO_TICKS(CONFIG_MOTOR_HOLD_MS));
        }
    }
}

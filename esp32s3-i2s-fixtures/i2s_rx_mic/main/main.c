// ESP32-S3 I2S RX fixture: INMP441 (24-bit data in a 32-bit slot, MSB first, I2S Philips)
// read with the i2s_std driver; samples printed on UART0.
// INMP441 L/R pin tied to GND => data on the left slot, so we read mono-left.
#include <stdint.h>
#include <stdio.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2s_std.h"
#include "esp_log.h"

#define N 64

void app_main(void)
{
    i2s_chan_handle_t rx;
    i2s_chan_config_t cc = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1, I2S_ROLE_MASTER);
    ESP_ERROR_CHECK(i2s_new_channel(&cc, NULL, &rx));

    i2s_std_config_t cfg = {
        .clk_cfg  = I2S_STD_CLK_DEFAULT_CONFIG(CONFIG_RX_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = CONFIG_RX_GPIO_SCK,
            .ws   = CONFIG_RX_GPIO_WS,
            .dout = I2S_GPIO_UNUSED,
            .din  = CONFIG_RX_GPIO_SD,
        },
    };
    cfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(rx, &cfg));
    ESP_ERROR_CHECK(i2s_channel_enable(rx));
    printf("I2S_RX_START rate=%d sck=%d ws=%d sd=%d\n", CONFIG_RX_SAMPLE_RATE,
           CONFIG_RX_GPIO_SCK, CONFIG_RX_GPIO_WS, CONFIG_RX_GPIO_SD);

    static int32_t buf[N];
    for (int blk = 0;; blk++) {
        size_t r = 0;
        ESP_ERROR_CHECK(i2s_channel_read(rx, buf, sizeof(buf), &r, portMAX_DELAY));
        int n = r / sizeof(int32_t);
        printf("I2S_RX blk=%d n=%d raw0=0x%08lx s24:", blk, n, (unsigned long)buf[0]);
        for (int i = 0; i < n && i < 8; i++) printf(" %ld", (long)(buf[i] >> 8)); // 24-bit signed
        printf("\n");
        if (blk >= 2000) vTaskDelay(portMAX_DELAY);
    }
}

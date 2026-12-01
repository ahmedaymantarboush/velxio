// ESP32-S3 I2S TX fixture: stereo sine to a MAX98357A using the i2s_std driver.
// Left = 440 Hz, right = 880 Hz. Width chosen via menuconfig (16/24/32).
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2s_std.h"
#include "driver/gpio.h"
#include "esp_log.h"

static const char *TAG = "i2s_tx";

#define FS      CONFIG_TX_SAMPLE_RATE
#define FRAMES  256

#if CONFIG_TX_BITS_16
 #define BITS 16
 #define DATA_W I2S_DATA_BIT_WIDTH_16BIT
 #define SLOT_W I2S_SLOT_BIT_WIDTH_16BIT
 typedef int16_t samp_t;
#elif CONFIG_TX_BITS_24
 #define BITS 24
 #define DATA_W I2S_DATA_BIT_WIDTH_24BIT
 #define SLOT_W I2S_SLOT_BIT_WIDTH_32BIT
 typedef int32_t samp_t;   // 24-bit value left-justified in 32-bit word
#else
 #define BITS 32
 #define DATA_W I2S_DATA_BIT_WIDTH_32BIT
 #define SLOT_W I2S_SLOT_BIT_WIDTH_32BIT
 typedef int32_t samp_t;
#endif

static samp_t buf[FRAMES * 2];

static samp_t to_sample(double v)  // v in [-1,1]
{
#if BITS == 16
    return (samp_t)(v * 20000.0);
#elif BITS == 24
    return (samp_t)((int32_t)(v * 6000000.0) << 8);   // 24-bit amplitude, MSB-aligned
#else
    return (samp_t)(v * 1500000000.0);
#endif
}

void app_main(void)
{
    i2s_chan_handle_t tx;
    i2s_chan_config_t cc = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    ESP_ERROR_CHECK(i2s_new_channel(&cc, &tx, NULL));

    i2s_std_config_t cfg = {
        .clk_cfg  = I2S_STD_CLK_DEFAULT_CONFIG(FS),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(DATA_W, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = CONFIG_TX_GPIO_BCLK,
            .ws   = CONFIG_TX_GPIO_WS,
            .dout = CONFIG_TX_GPIO_DOUT,
            .din  = I2S_GPIO_UNUSED,
        },
    };
    cfg.slot_cfg.slot_bit_width = SLOT_W;
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(tx, &cfg));
    ESP_ERROR_CHECK(i2s_channel_enable(tx));
    printf("I2S_TX_START bits=%d rate=%d bclk=%d ws=%d dout=%d\n", BITS, FS,
           CONFIG_TX_GPIO_BCLK, CONFIG_TX_GPIO_WS, CONFIG_TX_GPIO_DOUT);

    uint32_t n = 0, total = 0;
    int reports = 0;
    while (1) {
        for (int i = 0; i < FRAMES; i++, n++) {
            double t = (double)n / FS;
            buf[2 * i]     = to_sample(sin(2 * M_PI * 440.0 * t));
            buf[2 * i + 1] = to_sample(sin(2 * M_PI * 880.0 * t));
        }
        size_t w = 0;
        ESP_ERROR_CHECK(i2s_channel_write(tx, buf, sizeof(buf), &w, portMAX_DELAY));
        total += w;
        if (n % FS < FRAMES) {
            printf("I2S_TX_OK bytes_written=%u first_L=%ld first_R=%ld\n", (unsigned)total,
                   (long)buf[0], (long)buf[1]);
            if (++reports >= 1000) vTaskDelay(portMAX_DELAY);
        }
    }
}

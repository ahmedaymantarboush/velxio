// ESP32-S3 OV2640 fixture: esp32-camera (LCD_CAM peripheral), JPEG QVGA 320x240.
// Pins follow ESP32-S3-EYE style wiring (see README).
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_camera.h"
#include "esp_rom_crc.h"
#include "esp_log.h"
#include "driver/i2c.h"

void app_main(void)
{
    camera_config_t c = {
        .pin_pwdn = -1, .pin_reset = -1,
        .pin_xclk = 15, .pin_sccb_sda = -1, .pin_sccb_scl = -1, .sccb_i2c_port = 0,
        .pin_d0 = 11, .pin_d1 = 9, .pin_d2 = 8, .pin_d3 = 10,
        .pin_d4 = 12, .pin_d5 = 18, .pin_d6 = 17, .pin_d7 = 16,
        .pin_vsync = 6, .pin_href = 7, .pin_pclk = 13,
        .xclk_freq_hz = 20000000,
        .ledc_timer = LEDC_TIMER_0, .ledc_channel = LEDC_CHANNEL_0,
        .pixel_format = PIXFORMAT_JPEG,
        .frame_size = FRAMESIZE_QVGA,
        .jpeg_quality = 12,
        .fb_count = 1,
        .fb_location = CAMERA_FB_IN_DRAM,
        .grab_mode = CAMERA_GRAB_LATEST,
    };
    // SCCB on I2C port 0 (SDA 4, SCL 5), legacy driver installed by the app; esp32-camera reuses it.
    i2c_config_t ic = { .mode = I2C_MODE_MASTER, .sda_io_num = 4, .scl_io_num = 5,
                        .sda_pullup_en = GPIO_PULLUP_ENABLE, .scl_pullup_en = GPIO_PULLUP_ENABLE,
                        .master.clk_speed = 100000 };
    ESP_ERROR_CHECK(i2c_param_config(I2C_NUM_0, &ic));
    ESP_ERROR_CHECK(i2c_driver_install(I2C_NUM_0, I2C_MODE_MASTER, 0, 0, 0));
    printf("CAM_START sccb=i2c0 sda=4 scl=5 xclk=15 vsync=6 href=7 pclk=13\n");
    esp_err_t err = esp_camera_init(&c);
    if (err != ESP_OK) {
        printf("CAM_INIT_FAIL err=0x%x\n", err);
        vTaskDelay(portMAX_DELAY);
    }
    sensor_t *s = esp_camera_sensor_get();
    printf("CAM_INIT_OK pid=0x%04x\n", s ? s->id.PID : 0);
    for (int i = 0;; i++) {
        camera_fb_t *fb = esp_camera_fb_get();
        if (!fb) { printf("CAM_FRAME_FAIL\n"); vTaskDelay(pdMS_TO_TICKS(500)); continue; }
        printf("CAM_FRAME n=%d %dx%d len=%u jpeg_soi=%02x%02x crc=%08x\n", i, fb->width, fb->height,
               (unsigned)fb->len, fb->buf[0], fb->buf[1],
               (unsigned)esp_rom_crc32_le(0, fb->buf, fb->len));
        esp_camera_fb_return(fb);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

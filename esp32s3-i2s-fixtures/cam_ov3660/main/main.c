// ESP32-S3 OV3660 fixture: esp32-camera (LCD_CAM peripheral) against the OV3660
// twin, at the size and pixel format this build was configured with (menuconfig
// "OV3660 camera fixture"; defaults JPEG 320x240).
//
// Pins: the ESP32-S3-CAM N16R8 board's own camera wiring (XCLK 15, SCCB SDA 4 /
// SCL 5 on I2C port 1, DVP D0-D7 11/9/8/10/12/18/17/16, VSYNC 6, HREF 7,
// PCLK 13). Frame buffer in internal DRAM: QEMU models no octal PSRAM.
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_camera.h"
#include "esp_rom_crc.h"
#include "sdkconfig.h"

#if CONFIG_CAM_FMT_JPEG
#define FIX_PIXFORMAT PIXFORMAT_JPEG
#define FIX_PIXNAME   "JPEG"
#elif CONFIG_CAM_FMT_RGB565
#define FIX_PIXFORMAT PIXFORMAT_RGB565
#define FIX_PIXNAME   "RGB565"
#else
#define FIX_PIXFORMAT PIXFORMAT_YUV422
#define FIX_PIXNAME   "YUV422"
#endif

#if CONFIG_CAM_SIZE_QVGA
#define FIX_FRAMESIZE FRAMESIZE_QVGA
#define FIX_SIZENAME  "QVGA"
#elif CONFIG_CAM_SIZE_VGA
#define FIX_FRAMESIZE FRAMESIZE_VGA
#define FIX_SIZENAME  "VGA"
#elif CONFIG_CAM_SIZE_SVGA
#define FIX_FRAMESIZE FRAMESIZE_SVGA
#define FIX_SIZENAME  "SVGA"
#elif CONFIG_CAM_SIZE_QXGA
#define FIX_FRAMESIZE FRAMESIZE_QXGA
#define FIX_SIZENAME  "QXGA"
#else
#define FIX_FRAMESIZE FRAMESIZE_UXGA
#define FIX_SIZENAME  "UXGA"
#endif

#if CONFIG_CAM_FB_PSRAM
#define FIX_FBLOC CAMERA_FB_IN_PSRAM
#else
#define FIX_FBLOC CAMERA_FB_IN_DRAM
#endif

void app_main(void)
{
    camera_config_t c = {
        .pin_pwdn = -1, .pin_reset = -1,
        .pin_xclk = 15, .pin_sccb_sda = 4, .pin_sccb_scl = 5,
        .pin_d0 = 11, .pin_d1 = 9, .pin_d2 = 8, .pin_d3 = 10,
        .pin_d4 = 12, .pin_d5 = 18, .pin_d6 = 17, .pin_d7 = 16,
        .pin_vsync = 6, .pin_href = 7, .pin_pclk = 13,
        .xclk_freq_hz = 20000000,
        .ledc_timer = LEDC_TIMER_0, .ledc_channel = LEDC_CHANNEL_0,
        .pixel_format = FIX_PIXFORMAT,
        .frame_size = FIX_FRAMESIZE,
        .jpeg_quality = 12,
        .fb_count = 1,
        .fb_location = FIX_FBLOC,
        .grab_mode = CAMERA_GRAB_LATEST,
    };
    printf("CAM_START sensor=OV3660 size=%s fmt=%s xclk=15 sda=4 scl=5 vsync=6 href=7 pclk=13\n",
           FIX_SIZENAME, FIX_PIXNAME);
    esp_err_t err = esp_camera_init(&c);
    if (err != ESP_OK) {
        printf("CAM_INIT_FAIL err=0x%x\n", err);
        vTaskDelay(portMAX_DELAY);
    }
    sensor_t *s = esp_camera_sensor_get();
    printf("CAM_INIT_OK pid=0x%04x size=%s fmt=%s\n", s ? s->id.PID : 0, FIX_SIZENAME, FIX_PIXNAME);
    for (int i = 0;; i++) {
        camera_fb_t *fb = esp_camera_fb_get();
        if (!fb) { printf("CAM_FRAME_FAIL\n"); vTaskDelay(pdMS_TO_TICKS(500)); continue; }
        printf("CAM_FRAME n=%d %dx%d len=%u first=%02x%02x crc=%08x\n", i, fb->width, fb->height,
               (unsigned)fb->len, fb->buf[0], fb->buf[1],
               (unsigned)esp_rom_crc32_le(0, fb->buf, fb->len));
        esp_camera_fb_return(fb);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

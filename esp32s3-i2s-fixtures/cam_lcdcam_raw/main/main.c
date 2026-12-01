// ESP32-S3 raw LCD_CAM camera-receive fixture (no SCCB / no sensor probe, no esp32-camera).
// Programs LCD_CAM (DVP receive, 8-bit) + GDMA RX channel (peripheral 5) the same way
// esp32-camera's target/esp32s3/ll_cam.c does, then polls for frames. Frames are expected
// to be JPEG (host pushes 320x240). Polling only, no ISRs.
#include <stdio.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_heap_caps.h"
#include "esp_private/gdma.h"
#include "esp_private/periph_ctrl.h"
#include "hal/dma_types.h"
#include "soc/lcd_cam_struct.h"
#include "soc/gdma_struct.h"
#include "soc/periph_defs.h"

#define CHUNK     2048              // bytes per GDMA node and per LCD_CAM EOF chunk
#define NODES     16                // 32 KB frame buffer
#define XCLK_HZ   20000000

static dma_descriptor_t *desc;
static uint8_t *buf;

static void setup_chain(void)
{
    for (int i = 0; i < NODES; i++) {
        desc[i].dw0.size = CHUNK;
        desc[i].dw0.length = 0;
        desc[i].dw0.suc_eof = 0;
        desc[i].dw0.owner = DMA_DESCRIPTOR_BUFFER_OWNER_DMA;
        desc[i].buffer = buf + i * CHUNK;
        desc[i].next = (i + 1 < NODES) ? &desc[i + 1] : NULL;
    }
    memset(buf, 0, NODES * CHUNK);
}

void app_main(void)
{
    printf("CAMLC_START raw LCD_CAM, chunk=%d nodes=%d xclk=%d\n", CHUNK, NODES, XCLK_HZ);
    desc = heap_caps_aligned_calloc(16, NODES, sizeof(dma_descriptor_t), MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    buf  = heap_caps_aligned_calloc(16, NODES, CHUNK, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    if (!desc || !buf) { printf("CAMLC_FAIL alloc\n"); vTaskDelay(portMAX_DELAY); }

    periph_module_enable(PERIPH_LCD_CAM_MODULE);
    periph_module_reset(PERIPH_LCD_CAM_MODULE);

    gdma_channel_handle_t ch = NULL;
    gdma_channel_alloc_config_t ac = { .direction = GDMA_CHANNEL_DIRECTION_RX };
    ESP_ERROR_CHECK(gdma_new_channel(&ac, &ch));
    int n = -1;
    ESP_ERROR_CHECK(gdma_get_channel_id(ch, &n));
    printf("CAMLC_GDMA channel=%d\n", n);

    GDMA.channel[n].in.int_clr.val = ~0;
    GDMA.channel[n].in.int_ena.val = 0;
    GDMA.channel[n].in.conf0.val = 0;
    GDMA.channel[n].in.conf0.in_rst = 1;
    GDMA.channel[n].in.conf0.in_rst = 0;
    GDMA.channel[n].in.conf0.indscr_burst_en = 1;
    GDMA.channel[n].in.conf0.in_data_burst_en = 1;
    GDMA.channel[n].in.conf1.in_check_owner = 0;
    GDMA.channel[n].in.peri_sel.sel = 5;   // LCD_CAM

    LCD_CAM.cam_ctrl.val = 0;
    LCD_CAM.cam_ctrl.cam_clkm_div_b = 0;
    LCD_CAM.cam_ctrl.cam_clkm_div_a = 0;
    LCD_CAM.cam_ctrl.cam_clkm_div_num = 160000000 / XCLK_HZ;
    LCD_CAM.cam_ctrl.cam_clk_sel = 3;
    LCD_CAM.cam_ctrl.cam_stop_en = 0;
    LCD_CAM.cam_ctrl.cam_vsync_filter_thres = 4;
    LCD_CAM.cam_ctrl.cam_update = 0;
    LCD_CAM.cam_ctrl.cam_byte_order = 0;
    LCD_CAM.cam_ctrl.cam_bit_order = 0;
    LCD_CAM.cam_ctrl.cam_line_int_en = 0;
    LCD_CAM.cam_ctrl.cam_vs_eof_en = 0;
    LCD_CAM.cam_ctrl1.val = 0;
    LCD_CAM.cam_ctrl1.cam_rec_data_bytelen = CHUNK - 1;
    LCD_CAM.cam_ctrl1.cam_vsync_filter_en = 1;
    LCD_CAM.cam_ctrl1.cam_2byte_en = 0;
    LCD_CAM.cam_rgb_yuv.val = 0;
    LCD_CAM.cam_ctrl.cam_update = 1;
    LCD_CAM.cam_ctrl1.cam_start = 1;
    printf("CAMLC_CFG cam_ctrl=0x%08lx cam_ctrl1=0x%08lx\n",
           (unsigned long)LCD_CAM.cam_ctrl.val, (unsigned long)LCD_CAM.cam_ctrl1.val);

    for (int frame = 0;; frame++) {
        setup_chain();
        LCD_CAM.cam_ctrl1.cam_start = 0;
        GDMA.channel[n].in.int_clr.val = ~0;
        LCD_CAM.cam_ctrl1.cam_reset = 1;  LCD_CAM.cam_ctrl1.cam_reset = 0;
        LCD_CAM.cam_ctrl1.cam_afifo_reset = 1;  LCD_CAM.cam_ctrl1.cam_afifo_reset = 0;
        GDMA.channel[n].in.conf0.in_rst = 1;  GDMA.channel[n].in.conf0.in_rst = 0;
        LCD_CAM.cam_ctrl1.cam_rec_data_bytelen = CHUNK - 1;
        GDMA.channel[n].in.link.addr = ((uint32_t)&desc[0]) & 0xfffff;
        GDMA.channel[n].in.link.start = 1;
        LCD_CAM.cam_ctrl.cam_update = 1;
        LCD_CAM.cam_ctrl1.cam_start = 1;

        // Collect EOF chunks until the JPEG EOI shows up or 3 s pass.
        int chunks = 0, eoi_at = -1;
        TickType_t t0 = xTaskGetTickCount();
        while (xTaskGetTickCount() - t0 < pdMS_TO_TICKS(3000) && chunks < NODES) {
            if (GDMA.channel[n].in.int_raw.in_suc_eof) {
                GDMA.channel[n].in.int_clr.in_suc_eof = 1;
                chunks++;
                const uint8_t *c = buf + (chunks - 1) * CHUNK;
                for (int i = CHUNK - 2; i >= 0; i--) {
                    if (c[i] == 0xFF && c[i + 1] == 0xD9) { eoi_at = (chunks - 1) * CHUNK + i; break; }
                }
                // first EOI after real data: walk forward for the first FFD9 in the chunk
                if (eoi_at >= 0) {
                    for (int i = 0; i + 1 < CHUNK; i++)
                        if (c[i] == 0xFF && c[i + 1] == 0xD9) { eoi_at = (chunks - 1) * CHUNK + i; break; }
                    break;
                }
            } else {
                vTaskDelay(1);
            }
        }
        if (chunks == 0) {
            printf("CAMLC_NO_FRAME frame=%d vsync_raw=%d\n", frame, (int)LCD_CAM.lc_dma_int_raw.cam_vsync_int_raw);
            vTaskDelay(pdMS_TO_TICKS(500));
            continue;
        }
        // Find a JPEG SOI at the start
        printf("CAMLC_FRAME n=%d chunks=%d soi=%02x%02x eoi_offset=%d first8=%02x%02x%02x%02x%02x%02x%02x%02x\n",
               frame, chunks, buf[0], buf[1], eoi_at,
               buf[0], buf[1], buf[2], buf[3], buf[4], buf[5], buf[6], buf[7]);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

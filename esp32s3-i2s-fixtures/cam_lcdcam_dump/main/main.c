// LCD_CAM descriptor/chunk dump fixture (esp32-camera style framing, no sensor).
// 16 GDMA nodes of CHUNK bytes (linear chain, or circular ring with CONFIG_DUMP_RING),
// cam_rec_data_bytelen = CHUNK-1, JPEG pushed by the host. Starts the receiver, lets it run
// ~WAIT_MS, stops it, then dumps what the DMA left: per node length / suc_eof / owner /
// first4 / last4 and the position of FF D9, plus GDMA/LCD_CAM state and interrupt raw bits.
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

#ifdef CONFIG_DUMP_RING
#define DUMP_RING 1
#else
#define DUMP_RING 0
#endif
#define CHUNK   CONFIG_DUMP_CHUNK
#define NODES   16
#define WAIT_MS 120

static dma_descriptor_t *desc;
static uint8_t *buf;

static void dump(int n, const char *tag)
{
    printf("CAMDUMP_BEGIN %s ring=%d chunk=%d\n", tag, DUMP_RING, CHUNK);
    printf("CAMDUMP_REGS in.int_raw=0x%08lx lc_dma_int_raw=0x%08lx suc_eof_des_addr=0x%08lx desc0=0x%08lx in.state=0x%08lx in.link.addr=0x%08lx\n",
           (unsigned long)GDMA.channel[n].in.int_raw.val, (unsigned long)LCD_CAM.lc_dma_int_raw.val,
           (unsigned long)GDMA.channel[n].in.suc_eof_des_addr, (unsigned long)(uintptr_t)&desc[0],
           (unsigned long)GDMA.channel[n].in.state.val, (unsigned long)GDMA.channel[n].in.link.addr);
    for (int i = 0; i < NODES; i++) {
        const uint8_t *c = buf + i * CHUNK;
        int ffd9 = -1;
        for (int k = 0; k + 1 < CHUNK; k++) if (c[k] == 0xFF && c[k + 1] == 0xD9) { ffd9 = k; break; }
        int soi = (c[0] == 0xFF && c[1] == 0xD8);
        printf("CAMDUMP_NODE %02d len=%u size=%u suc_eof=%u owner=%u first4=%02x%02x%02x%02x last4=%02x%02x%02x%02x soi=%d first_ffd9=%d\n",
               i, (unsigned)desc[i].dw0.length, (unsigned)desc[i].dw0.size, (unsigned)desc[i].dw0.suc_eof,
               (unsigned)desc[i].dw0.owner, c[0], c[1], c[2], c[3], c[CHUNK-4], c[CHUNK-3], c[CHUNK-2], c[CHUNK-1],
               soi, ffd9);
    }
    printf("CAMDUMP_END\n");
}

void app_main(void)
{
    printf("CAMDUMP_START chunk=%d nodes=%d ring=%d\n", CHUNK, NODES, DUMP_RING);
    desc = heap_caps_aligned_calloc(16, NODES, sizeof(dma_descriptor_t), MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    buf  = heap_caps_aligned_calloc(16, NODES, CHUNK, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    periph_module_enable(PERIPH_LCD_CAM_MODULE);
    periph_module_reset(PERIPH_LCD_CAM_MODULE);
    gdma_channel_handle_t ch = NULL;
    gdma_channel_alloc_config_t ac = { .direction = GDMA_CHANNEL_DIRECTION_RX };
    ESP_ERROR_CHECK(gdma_new_channel(&ac, &ch));
    int n = -1;
    ESP_ERROR_CHECK(gdma_get_channel_id(ch, &n));

    GDMA.channel[n].in.int_clr.val = ~0;
    GDMA.channel[n].in.int_ena.val = 0;
    GDMA.channel[n].in.conf0.val = 0;
    GDMA.channel[n].in.conf0.in_rst = 1;
    GDMA.channel[n].in.conf0.in_rst = 0;
    GDMA.channel[n].in.conf0.indscr_burst_en = 1;
    GDMA.channel[n].in.conf0.in_data_burst_en = 1;
    GDMA.channel[n].in.conf1.in_check_owner = 0;
    GDMA.channel[n].in.peri_sel.sel = 5;

    LCD_CAM.cam_ctrl.val = 0;
    LCD_CAM.cam_ctrl.cam_clkm_div_num = 160000000 / 20000000;
    LCD_CAM.cam_ctrl.cam_clk_sel = 3;
    LCD_CAM.cam_ctrl.cam_vsync_filter_thres = 4;
    LCD_CAM.cam_ctrl1.val = 0;
    LCD_CAM.cam_ctrl1.cam_rec_data_bytelen = CHUNK - 1;
    LCD_CAM.cam_ctrl1.cam_vsync_filter_en = 1;
    LCD_CAM.cam_rgb_yuv.val = 0;
    LCD_CAM.cam_ctrl.cam_update = 1;
    LCD_CAM.cam_ctrl1.cam_start = 1;

    for (int round = 0;; round++) {
        for (int i = 0; i < NODES; i++) {
            desc[i].dw0.size = CHUNK;  desc[i].dw0.length = 0;  desc[i].dw0.suc_eof = 0;
            desc[i].dw0.owner = DMA_DESCRIPTOR_BUFFER_OWNER_DMA;
            desc[i].buffer = buf + i * CHUNK;
            desc[i].next = (i + 1 < NODES) ? &desc[i + 1] : (DUMP_RING ? &desc[0] : NULL);
        }
        memset(buf, 0, NODES * CHUNK);
        LCD_CAM.cam_ctrl1.cam_start = 0;
        GDMA.channel[n].in.int_clr.val = ~0;
        LCD_CAM.lc_dma_int_clr.val = ~0;
        LCD_CAM.cam_ctrl1.cam_reset = 1;  LCD_CAM.cam_ctrl1.cam_reset = 0;
        LCD_CAM.cam_ctrl1.cam_afifo_reset = 1;  LCD_CAM.cam_ctrl1.cam_afifo_reset = 0;
        GDMA.channel[n].in.conf0.in_rst = 1;  GDMA.channel[n].in.conf0.in_rst = 0;
        LCD_CAM.cam_ctrl1.cam_rec_data_bytelen = CHUNK - 1;
        GDMA.channel[n].in.link.addr = ((uint32_t)&desc[0]) & 0xfffff;
        GDMA.channel[n].in.link.start = 1;
        LCD_CAM.cam_ctrl.cam_update = 1;
        LCD_CAM.cam_ctrl1.cam_start = 1;
        vTaskDelay(pdMS_TO_TICKS(WAIT_MS));
        LCD_CAM.cam_ctrl1.cam_start = 0;
        GDMA.channel[n].in.link.stop = 1;
        vTaskDelay(pdMS_TO_TICKS(20));
        dump(n, "after_run");
        vTaskDelay(pdMS_TO_TICKS(1500));
    }
}

// ESP32-S3 firmware for the Inputs panel (ADC + touch injection) proof.
// Every 500 ms it prints ADC1 raw/mV of GPIO3 (CH2) and GPIO4 (CH3) and the
// raw counters of touch pads T5 (GPIO5) and T6 (GPIO6):
//   TA adc3=<raw> <mv>mV adc4=<raw> <mv>mV touch5=<raw> touch6=<raw>
#include <stdio.h>
#include <stdint.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_adc/adc_oneshot.h"
#include "driver/touch_pad.h"

void app_main(void)
{
    adc_oneshot_unit_handle_t h = NULL;
    adc_oneshot_unit_init_cfg_t u = { .unit_id = ADC_UNIT_1 };
    printf("TA boot adc_unit=%d\n", (int)adc_oneshot_new_unit(&u, &h));
    adc_oneshot_chan_cfg_t cc = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12 };
    adc_oneshot_config_channel(h, ADC_CHANNEL_2, &cc);   // GPIO3
    adc_oneshot_config_channel(h, ADC_CHANNEL_3, &cc);   // GPIO4

    esp_err_t r = touch_pad_init();
    printf("TA touch_init=%d\n", (int)r);
    touch_pad_config(5);
    touch_pad_config(6);

    for (;;) {
        int a3 = 0, a4 = 0;
        uint32_t t5 = 0, t6 = 0;
        adc_oneshot_read(h, ADC_CHANNEL_2, &a3);
        adc_oneshot_read(h, ADC_CHANNEL_3, &a4);
        touch_pad_read_raw_data(5, &t5);
        touch_pad_read_raw_data(6, &t6);
        printf("TA adc3=%d %dmV adc4=%d %dmV touch5=%u touch6=%u\n",
               a3, a3 * 3300 / 4095, a4, a4 * 3300 / 4095, (unsigned)t5, (unsigned)t6);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

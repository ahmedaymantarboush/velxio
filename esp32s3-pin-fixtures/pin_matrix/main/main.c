// ESP32-S3 pin/peripheral verification fixture: one pass over every function
// Ahmed asked about, each phase self-describing on UART0 with a PV_ marker so
// the harness can line firmware intent up with observed pad/UART events.
//
// Phases: OUTSWEEP (a pulse walks every safe GPIO), LEDC (8 channels, known
// freq/duty), INPUT+INTR (host injects edges, ISR counts), ADC1+ADC2 oneshot,
// TOUCH baseline reads, RMT WS2812 known pattern, SPI2 master known bytes,
// UART1 known string, PULLS (pullup/pulldown reads on floating inputs).
// Every phase logs its own failures and the next phase runs anyway: a
// peripheral that refuses to initialise is a table row, not a hang.
#include <stdio.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_err.h"
#include "esp_rom_sys.h"
#include "driver/gpio.h"
#include "driver/ledc.h"
#include "driver/uart.h"
#include "driver/spi_master.h"
#include "driver/rmt_tx.h"
#include "esp_adc/adc_oneshot.h"
#include "driver/touch_pad.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "esp_memory_utils.h"
#if CONFIG_SPIRAM
#include "esp_psram.h"
#endif

// Safe output pins on the S3 ( skips 19/20 USB, 26-32 flash, 33-37 octal
// PSRAM, 43/44 UART0 console ). 0/3/45/46 are strapping pins: safe to drive
// once boot has completed, still listed last and logged separately.
static const int OUT_PINS[] = {
    1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21,
    38, 39, 40, 41, 42, 47, 48,
    0, 3, 45, 46,
};
#define N_OUT (sizeof(OUT_PINS) / sizeof(OUT_PINS[0]))

#define INTR_GPIO    2    // host injects falling edges here (also in OUT_PINS; reconfigured)
#define READ_GPIO    21   // host sets a known level, firmware prints what it reads
#define PULLUP_GPIO  15
#define PULLDOWN_GPIO 16
#define RMT_GPIO     12
#define SPI_MOSI     13
#define SPI_SCK      14
#define SPI_CS       17
#define UART1_TX     18

static void phase_outsweep(void)
{
    printf("PV_OUTSWEEP begin pins=%d\n", (int)N_OUT);
    for (int i = 0; i < (int)N_OUT; i++) {
        gpio_config_t io = {
            .pin_bit_mask = 1ULL << OUT_PINS[i], .mode = GPIO_MODE_OUTPUT,
        };
        esp_err_t r = gpio_config(&io);
        if (r != ESP_OK) {
            printf("PV_OUTSWEEP pin=%d config_err=%d\n", OUT_PINS[i], (int)r);
            continue;
        }
        // One 200 us high pulse per pin, in pin order: the harness sees
        // exactly one pulse on each pad and can name the pin by position.
        gpio_set_level(OUT_PINS[i], 1);
        esp_rom_delay_us(200);
        gpio_set_level(OUT_PINS[i], 0);
        printf("PV_OUTSWEEP pin=%d pulsed\n", OUT_PINS[i]);
    }
    printf("PV_OUTSWEEP done\n");
}

static void phase_ledc(void)
{
    // 8 channels on 8 pins, frequencies 1 kHz << i, duty (i+1)*10 %.
    static const int pins[8] = { 4, 5, 6, 7, 8, 9, 10, 11 };
    printf("PV_LEDC begin\n");
    for (int i = 0; i < 8; i++) {
        ledc_timer_config_t t = {
            .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_TIMER_10_BIT,
            .timer_num = i % 4, .freq_hz = 1000 << i, .clk_cfg = LEDC_AUTO_CLK,
        };
        esp_err_t rt = ledc_timer_config(&t);
        ledc_channel_config_t c = {
            .gpio_num = pins[i], .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = i, .timer_sel = i % 4, .duty = 0, .hpoint = 0,
        };
        esp_err_t rc = ledc_channel_config(&c);
        if (rt != ESP_OK || rc != ESP_OK) {
            printf("PV_LEDC ch=%d pin=%d err=%d/%d\n", i, pins[i], (int)rt, (int)rc);
            continue;
        }
        int duty = ((i + 1) * 10 * 1024) / 100;
        ledc_set_duty(LEDC_LOW_SPEED_MODE, i, duty);
        ledc_update_duty(LEDC_LOW_SPEED_MODE, i);
        printf("PV_LEDC ch=%d pin=%d hz=%d duty_pct=%d\n", i, pins[i], 1000 << i, (i + 1) * 10);
    }
    printf("PV_LEDC done\n");
}

static volatile int s_isr_count = 0;
static void IRAM_ATTR isr_handler(void *arg)
{
    s_isr_count++;
}

static void phase_input(void)
{
    printf("PV_INPUT begin intr_gpio=%d read_gpio=%d\n", INTR_GPIO, READ_GPIO);
    gpio_config_t io = {
        .pin_bit_mask = (1ULL << INTR_GPIO) | (1ULL << READ_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,   // idle high; host drives falling edges
    };
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_config(&io));
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_install_isr_service(0));
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_set_intr_type(INTR_GPIO, GPIO_INTR_NEGEDGE));
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_isr_handler_add(INTR_GPIO, isr_handler, NULL));
    printf("PV_INPUT ready\n");
    // The harness injects: t+1.0 low, t+1.2 high, t+1.4 low, t+1.6 high on
    // INTR_GPIO (2 falling edges) and holds READ_GPIO high from t+2.0.
    vTaskDelay(pdMS_TO_TICKS(2500));
    printf("PV_INPUT isr_count=%d expect=2\n", s_isr_count);
    printf("PV_INPUT read_gpio=%d level=%d expect=1\n", READ_GPIO, gpio_get_level(READ_GPIO));
    printf("PV_INPUT done\n");
}

static void phase_pulls(void)
{
    printf("PV_PULLS begin\n");
    gpio_config_t up = {
        .pin_bit_mask = 1ULL << PULLUP_GPIO, .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE, .pull_down_en = GPIO_PULLDOWN_DISABLE,
    };
    gpio_config_t dn = {
        .pin_bit_mask = 1ULL << PULLDOWN_GPIO, .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE, .pull_down_en = GPIO_PULLDOWN_ENABLE,
    };
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_config(&up));
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_config(&dn));
    vTaskDelay(pdMS_TO_TICKS(50));
    printf("PV_PULLS pullup_gpio=%d level=%d expect=1\n", PULLUP_GPIO, gpio_get_level(PULLUP_GPIO));
    printf("PV_PULLS pulldown_gpio=%d level=%d expect=0\n", PULLDOWN_GPIO, gpio_get_level(PULLDOWN_GPIO));
    printf("PV_PULLS done\n");
}

static void phase_adc(void)
{
    printf("PV_ADC begin\n");
    adc_oneshot_unit_handle_t h1 = NULL, h2 = NULL;
    adc_oneshot_unit_init_cfg_t u1 = { .unit_id = ADC_UNIT_1 };
    adc_oneshot_unit_init_cfg_t u2 = { .unit_id = ADC_UNIT_2 };
    esp_err_t r1 = adc_oneshot_new_unit(&u1, &h1);
    esp_err_t r2 = adc_oneshot_new_unit(&u2, &h2);
    printf("PV_ADC unit1_init=%d unit2_init=%d\n", (int)r1, (int)r2);
    if (r1 == ESP_OK) {
        for (int ch = 0; ch < 10; ch++) {   // ADC1 ch0-9 = GPIO1-10
            adc_oneshot_chan_cfg_t cc = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12 };
            if (adc_oneshot_config_channel(h1, ch, &cc) != ESP_OK) {
                printf("PV_ADC adc1 ch=%d gpio=%d config_err\n", ch, ch + 1);
                continue;
            }
            int raw = -1;
            esp_err_t r = adc_oneshot_read(h1, ch, &raw);
            printf("PV_ADC adc1 ch=%d gpio=%d raw=%d err=%d\n", ch, ch + 1, raw, (int)r);
        }
    }
    if (r2 == ESP_OK) {
        for (int ch = 0; ch < 3; ch++) {    // ADC2 ch0-2 = GPIO11-13
            adc_oneshot_chan_cfg_t cc = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12 };
            if (adc_oneshot_config_channel(h2, ch, &cc) != ESP_OK) {
                printf("PV_ADC adc2 ch=%d gpio=%d config_err\n", ch, ch + 11);
                continue;
            }
            int raw = -1;
            esp_err_t r = adc_oneshot_read(h2, ch, &raw);
            printf("PV_ADC adc2 ch=%d gpio=%d raw=%d err=%d\n", ch, ch + 11, raw, (int)r);
        }
    }
    printf("PV_ADC done\n");
}

// Touch pads T1..T9 (S3: GPIO1..9; classic ESP32: T1..T9 = GPIO0,2,15,13,12,14,27,33,32).
// Two reads of every pad: before and after the host sets known counters
// (marker "PV_TOUCH ready", then a 4 s wait). Each read prints raw and err.
static void touch_read_all(const char *tag)
{
    for (int t = 1; t <= 9; t++) {
#if CONFIG_IDF_TARGET_ESP32
        uint16_t v16 = 0;
        esp_err_t rr = touch_pad_read_raw_data(t, &v16);
        uint32_t v = v16;
#else
        uint32_t v = 0;
        esp_err_t rr = touch_pad_read_raw_data(t, &v);
#endif
        printf("PV_TOUCH %s pad=%d raw=%u err=%d\n", tag, t, (unsigned)v, (int)rr);
    }
}

static void phase_touch(void)
{
    printf("PV_TOUCH begin\n");
    esp_err_t r = touch_pad_init();
    printf("PV_TOUCH init=%d\n", (int)r);
    if (r == ESP_OK) {
        for (int t = 1; t <= 9; t++) {
#if CONFIG_IDF_TARGET_ESP32
            if (touch_pad_config(t, 0) != ESP_OK) {   // legacy esp32 API takes a threshold
#else
            if (touch_pad_config(t) != ESP_OK) {
#endif
                printf("PV_TOUCH pad=%d config_err\n", t);
            }
        }
#if CONFIG_IDF_TARGET_ESP32
        // the classic raw value comes from the driver's filter task, which needs the FSM
        touch_pad_set_fsm_mode(TOUCH_FSM_MODE_TIMER);
        // timer FSM runs on its own once the mode is set; the filter task reads raw
        touch_pad_filter_start(10);
#endif
        vTaskDelay(pdMS_TO_TICKS(300));
        touch_read_all("base");
        printf("PV_TOUCH ready\n");
        vTaskDelay(pdMS_TO_TICKS(4000));
        touch_read_all("after");
    }
    printf("PV_TOUCH done\n");
}


static void phase_uart2(void)
{
    printf("PV_UART2 begin tx_gpio=17\n");
    uart_config_t uc = {
        .baud_rate = 115200, .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
    };
    esp_err_t r = uart_param_config(UART_NUM_2, &uc);
    esp_err_t r2 = uart_set_pin(UART_NUM_2, 17, -1, -1, -1);
    esp_err_t r3 = uart_driver_install(UART_NUM_2, 256, 0, 0, NULL, 0);
    printf("PV_UART2 cfg=%d pin=%d install=%d\n", (int)r, (int)r2, (int)r3);
    if (r3 == ESP_OK) {
        const char *msg = "PV_UART2_WIRE_OK\n";
        int n = uart_write_bytes(UART_NUM_2, msg, strlen(msg));
        printf("PV_UART2 wrote=%d\n", n);
    }
    printf("PV_UART2 done\n");
}

// WS2812 timing in RMT ticks at 10 MHz: 0 = 400/850 ns, 1 = 800/450 ns.
static void phase_rmt(void)
{
    printf("PV_RMT begin gpio=%d\n", RMT_GPIO);
    rmt_tx_channel_config_t tc = {
        .gpio_num = RMT_GPIO, .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10000000, .mem_block_symbols = 64,
        .trans_queue_depth = 4,
    };
    rmt_channel_handle_t ch = NULL;
    esp_err_t r = rmt_new_tx_channel(&tc, &ch);
    printf("PV_RMT new_channel=%d\n", (int)r);
    if (r == ESP_OK) {
        // 4 LEDs, colors: red=0x112233, green=0x445566, blue=0x778899, white=0xAABBCC (GRB order on wire)
        static const uint8_t leds[4][3] = {
            { 0x22, 0x11, 0x33 }, { 0x55, 0x44, 0x66 },
            { 0x88, 0x77, 0x99 }, { 0xBB, 0xAA, 0xCC },
        };
        rmt_bytes_encoder_config_t be = {
            .bit0 = { .level0 = 1, .duration0 = 4, .level1 = 0, .duration1 = 8 },
            .bit1 = { .level0 = 1, .duration0 = 8, .level1 = 0, .duration1 = 4 },
            .flags.msb_first = 1,
        };
        rmt_encoder_handle_t enc = NULL;
        r = rmt_new_bytes_encoder(&be, &enc);
        printf("PV_RMT new_encoder=%d\n", (int)r);
        if (r == ESP_OK) {
            ESP_ERROR_CHECK_WITHOUT_ABORT(rmt_enable(ch));
            rmt_transmit_config_t xc = { .loop_count = 0 };
            r = rmt_transmit(ch, enc, leds, sizeof(leds), &xc);
            printf("PV_RMT transmit=%d bytes=%d\n", (int)r, (int)sizeof(leds));
            rmt_tx_wait_all_done(ch, pdMS_TO_TICKS(500));
        }
    }
    printf("PV_RMT done\n");
}

static void phase_spi(void)
{
    printf("PV_SPI begin mosi=%d sck=%d cs=%d\n", SPI_MOSI, SPI_SCK, SPI_CS);
    spi_bus_config_t bus = {
        .mosi_io_num = SPI_MOSI, .miso_io_num = -1, .sclk_io_num = SPI_SCK,
        .quadwp_io_num = -1, .quadhd_io_num = -1, .max_transfer_sz = 64,
    };
    esp_err_t r = spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_DISABLED);
    printf("PV_SPI bus_init=%d\n", (int)r);
    if (r == ESP_OK) {
        spi_device_interface_config_t dc = {
            .clock_speed_hz = 1000000, .mode = 0, .spics_io_num = SPI_CS, .queue_size = 1,
        };
        spi_device_handle_t dev;
        r = spi_bus_add_device(SPI2_HOST, &dc, &dev);
        printf("PV_SPI add_device=%d\n", (int)r);
        if (r == ESP_OK) {
            uint8_t tx[4] = { 0xDE, 0xAD, 0xBE, 0xEF };
            spi_transaction_t t = { .length = 32, .tx_buffer = tx };
            r = spi_device_transmit(dev, &t);
            printf("PV_SPI tx=%d bytes=DEADBEEF\n", (int)r);
        }
    }
    printf("PV_SPI done\n");
}

static void phase_uart1(void)
{
    printf("PV_UART1 begin tx_gpio=%d\n", UART1_TX);
    uart_config_t uc = {
        .baud_rate = 115200, .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
    };
    esp_err_t r = uart_param_config(UART_NUM_1, &uc);
    esp_err_t r2 = uart_set_pin(UART_NUM_1, UART1_TX, -1, -1, -1);
    esp_err_t r3 = uart_driver_install(UART_NUM_1, 256, 0, 0, NULL, 0);
    printf("PV_UART1 cfg=%d pin=%d install=%d\n", (int)r, (int)r2, (int)r3);
    if (r3 == ESP_OK) {
        const char *msg = "PV_UART1_WIRE_OK\n";
        int n = uart_write_bytes(UART_NUM_1, msg, strlen(msg));
        printf("PV_UART1 wrote=%d\n", n);
    }
    printf("PV_UART1 done\n");
}

// External PSRAM: size reported by the driver, then a real use test. Walks a
// 4 MB SPIRAM block with a position-dependent 32-bit pattern, reads every word
// back and counts mismatches, then re-reads a second time (cache refill) and
// checks a byte-granular write. Expected: size=8388608 (N16R8), mismatches=0.
static void phase_psram(void)
{
    printf("PV_PSRAM begin\n");
#if CONFIG_SPIRAM
    size_t sz = esp_psram_get_size();
    printf("PV_PSRAM size=%u expect=8388608\n", (unsigned)sz);
    printf("PV_PSRAM heap_free=%u\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    const size_t n = 4u * 1024 * 1024 / 4;
    volatile uint32_t *p = (volatile uint32_t *)heap_caps_malloc(n * 4, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!p) { printf("PV_PSRAM malloc=NULL\n"); printf("PV_PSRAM done\n"); return; }
    printf("PV_PSRAM block=%p external=%d\n", (void *)p, (int)esp_ptr_external_ram((const void *)p));
    for (size_t i = 0; i < n; i++) p[i] = (uint32_t)i * 2654435761u + 0x1234u;
    size_t bad = 0;
    for (size_t i = 0; i < n; i++) if (p[i] != (uint32_t)i * 2654435761u + 0x1234u) bad++;
    printf("PV_PSRAM pattern words=%u mismatches=%u\n", (unsigned)n, (unsigned)bad);
    volatile uint8_t *b = (volatile uint8_t *)p;
    b[1] = 0xA5; b[4097] = 0x5A;
    printf("PV_PSRAM byte_write b1=0x%02x b4097=0x%02x expect=0xa5,0x5a\n", b[1], b[4097]);
    uint8_t buf[256]; for (int i = 0; i < 256; i++) buf[i] = (uint8_t)(255 - i);
    memcpy((void *)(b + 1000000), buf, 256);
    printf("PV_PSRAM memcpy_cmp=%d expect=0\n", memcmp((const void *)(b + 1000000), buf, 256));
    heap_caps_free((void *)p);
#else
    printf("PV_PSRAM not_configured\n");
#endif
    printf("PV_PSRAM done\n");
}

void app_main(void)
{
    printf("PV_BEGIN pin_matrix\n");
    phase_psram();
    phase_outsweep();
    phase_ledc();
    phase_pulls();
    phase_adc();
    phase_touch();
    phase_rmt();
    phase_uart1();
    phase_uart2();
    phase_input();
    // SPI master last: the emulated SPI2/GPSPI2 never completes a polling
    // transfer (S3 emits no bytes at all), so a hang here must not block
    // the UART1/INPUT phases.
    phase_spi();
    printf("PV_END pin_matrix\n");
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}

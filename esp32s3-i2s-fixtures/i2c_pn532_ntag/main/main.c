// PN532 on I2C 0x24 reading/writing an NTAG215 (new i2c_master driver). Minimal driver, UM0701-02 framing.
// Prints PN532_* lines on UART0.
#include <stdio.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/i2c_master.h"
#include "esp_err.h"

static i2c_master_dev_handle_t nfc;

static esp_err_t send_cmd(const uint8_t *p, int n)  // p = command byte + params
{
    uint8_t f[64]; int len = n + 1, i = 0;
    f[i++] = 0x00; f[i++] = 0x00; f[i++] = 0xFF; f[i++] = len; f[i++] = (uint8_t)(0x100 - len);
    f[i++] = 0xD4; uint8_t s = 0xD4;
    for (int k = 0; k < n; k++) { f[i++] = p[k]; s += p[k]; }
    f[i++] = (uint8_t)(0x100 - s); f[i++] = 0x00;
    return i2c_master_transmit(nfc, f, i, 300);
}

static bool wait_ready(int ms)
{
    for (int t = 0; t < ms; t += 10) {
        uint8_t st = 0;
        if (i2c_master_receive(nfc, &st, 1, 100) == ESP_OK && (st & 1)) return true;
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    return false;
}

// read status + frame; returns payload length (after TFI), copies payload (starting at response code D5-1)
static int read_frame(uint8_t *out, int max)
{
    uint8_t b[64] = { 0 };
    if (i2c_master_receive(nfc, b, 32, 300) != ESP_OK) return -1;
    if (b[0] != 1) return -2;
    // b[1..3]=00 00 FF ; b[4]=len; b[5]=lcs; b[6]=TFI
    if (b[1] != 0 || b[2] != 0 || b[3] != 0xFF) return -3;
    int len = b[4];
    if (len < 1 || len > 24) return -4;
    int n = len - 1; if (n > max) n = max;
    memcpy(out, &b[7], n);
    return n;
}

static int xfer(const uint8_t *p, int n, uint8_t *resp, int max)
{
    esp_err_t e = send_cmd(p, n);
    if (e != ESP_OK) { printf("PN532_TX_FAIL cmd=0x%02x err=%s\n", p[0], esp_err_to_name(e)); return -10; }
    if (!wait_ready(500)) { printf("PN532_NO_ACK cmd=0x%02x\n", p[0]); return -11; }
    uint8_t ack[8] = { 0 };
    i2c_master_receive(nfc, ack, 7, 300);
    if (!wait_ready(1000)) { printf("PN532_NO_RESP cmd=0x%02x\n", p[0]); return -12; }
    return read_frame(resp, max);
}

void app_main(void)
{
    i2c_master_bus_handle_t bus;
    i2c_master_bus_config_t bc = {
        .i2c_port = CONFIG_I2CF_PORT, .sda_io_num = CONFIG_I2CF_SDA, .scl_io_num = CONFIG_I2CF_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7, .flags.enable_internal_pullup = true,
    };
    ESP_ERROR_CHECK(i2c_new_master_bus(&bc, &bus));
    i2c_device_config_t dc = { .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = 0x24,
                               .scl_speed_hz = CONFIG_I2CF_FREQ };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &dc, &nfc));
    printf("PN532_START port=%d sda=%d scl=%d addr=0x24\n", CONFIG_I2CF_PORT, CONFIG_I2CF_SDA, CONFIG_I2CF_SCL);
    uint8_t r[32]; int n;

    uint8_t gfv[] = { 0x02 };
    n = xfer(gfv, 1, r, sizeof r);
    if (n >= 5) printf("PN532_FW ic=0x%02x ver=%d.%d support=0x%02x\n", r[1], r[2], r[3], r[4]);
    else printf("PN532_FW_FAIL n=%d\n", n);

    uint8_t sam[] = { 0x14, 0x01, 0x14, 0x01 };
    n = xfer(sam, 4, r, sizeof r);
    printf("PN532_SAM %s n=%d\n", (n >= 1 && r[0] == 0x15) ? "OK" : "FAIL", n);

    for (int loop = 0;; loop++) {
        uint8_t lpt[] = { 0x4A, 0x01, 0x00 };
        n = xfer(lpt, 3, r, sizeof r);
        if (n < 7 || r[1] < 1) { printf("PN532_NO_TAG n=%d loop=%d\n", n, loop); vTaskDelay(pdMS_TO_TICKS(1000)); continue; }
        int uidlen = r[6];
        printf("PN532_TAG atqa=%02x%02x sak=%02x uidlen=%d uid=", r[3], r[4], r[5], uidlen);
        for (int i = 0; i < uidlen && i < 10; i++) printf("%02x", r[7 + i]);
        printf("\n");

        uint8_t gv[] = { 0x40, 0x01, 0x60 };
        n = xfer(gv, 3, r, sizeof r);
        printf("PN532_NTAG_VERSION status=0x%02x data=", n >= 2 ? r[1] : 0xEE);
        for (int i = 2; i < n; i++) printf("%02x", r[i]);
        printf("\n");

        uint8_t rd[] = { 0x40, 0x01, 0x30, 0x04 };       // READ page 4 -> 16 bytes
        n = xfer(rd, 4, r, sizeof r);
        printf("PN532_READ page=4 status=0x%02x data=", n >= 2 ? r[1] : 0xEE);
        for (int i = 2; i < n; i++) printf("%02x", r[i]);
        printf("\n");

        uint8_t wr[] = { 0x40, 0x01, 0xA2, 0x05, 0xDE, 0xAD, 0xBE, 0xEF };   // WRITE page 5
        n = xfer(wr, 8, r, sizeof r);
        printf("PN532_WRITE page=5 status=0x%02x n=%d\n", n >= 2 ? r[1] : 0xEE, n);

        n = xfer(rd, 4, r, sizeof r);
        printf("PN532_READBACK page=4 status=0x%02x data=", n >= 2 ? r[1] : 0xEE);
        for (int i = 2; i < n; i++) printf("%02x", r[i]);
        printf("\n");
        uint8_t rel[] = { 0x52, 0x00 };
        xfer(rel, 2, r, sizeof r);
        vTaskDelay(pdMS_TO_TICKS(3000));
    }
}

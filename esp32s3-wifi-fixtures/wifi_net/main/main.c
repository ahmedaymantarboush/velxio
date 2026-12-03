/* Wi-Fi + DNS + HTTP + SNTP + wss on ESP32-S3 inside the Velxio QEMU build.
 * Every stage prints a VX_ marker on UART0 so a log reader can tell which one failed. */
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <sys/time.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/event_groups.h"
#include "esp_log.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "esp_sntp.h"
#include "esp_http_client.h"
#include "esp_crt_bundle.h"
#include "esp_websocket_client.h"
#include "nvs_flash.h"
#include "lwip/netdb.h"

#define SSID "Velxio-GUEST"
static EventGroupHandle_t eg;
#define GOT_IP BIT0
#define FAIL   BIT1
#define WS_UP  BIT2
#define WS_ECHO BIT3
static int retries;

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        printf("VX_EVENT sta_start\n"); esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        printf("VX_EVENT sta_connected\n");
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *d = data;
        printf("VX_EVENT sta_disconnected reason=%d retry=%d\n", d->reason, retries);
        if (++retries < 6) esp_wifi_connect(); else xEventGroupSetBits(eg, FAIL);
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *e = data;
        printf("VX_GOT_IP " IPSTR " gw " IPSTR "\n", IP2STR(&e->ip_info.ip), IP2STR(&e->ip_info.gw));
        xEventGroupSetBits(eg, GOT_IP);
    }
}

static esp_err_t http_ev(esp_http_client_event_t *e) { return ESP_OK; }

static void ws_ev(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    esp_websocket_event_data_t *d = data;
    if (id == WEBSOCKET_EVENT_CONNECTED) { printf("VX_WSS_CONNECTED\n"); xEventGroupSetBits(eg, WS_UP); }
    else if (id == WEBSOCKET_EVENT_DATA && d->op_code == 0x1) {
        printf("VX_WSS_RX %.*s\n", d->data_len > 60 ? 60 : d->data_len, (char *)d->data_ptr);
        if (d->data_len >= 9 && memmem(d->data_ptr, d->data_len, "velxio-hi", 9)) xEventGroupSetBits(eg, WS_ECHO);
    } else if (id == WEBSOCKET_EVENT_ERROR) printf("VX_WSS_ERROR\n");
    else if (id == WEBSOCKET_EVENT_DISCONNECTED) printf("VX_WSS_DISCONNECTED\n");
}

void app_main(void)
{
    printf("VX_BOOT wifi_net\n");
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    eg = xEventGroupCreate();
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_err_t r = esp_wifi_init(&cfg);
    printf("VX_WIFI_INIT %s\n", esp_err_to_name(r));
    if (r != ESP_OK) return;
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());

    /* scan */
    r = esp_wifi_scan_start(NULL, true);
    uint16_t n = 0; esp_wifi_scan_get_ap_num(&n);
    printf("VX_SCAN rc=%s count=%u\n", esp_err_to_name(r), n);
    wifi_ap_record_t recs[8]; uint16_t m = 8; esp_wifi_scan_get_ap_records(&m, recs);
    for (int i = 0; i < m; i++) printf("VX_SCAN_AP %s ch=%d rssi=%d\n", recs[i].ssid, recs[i].primary, recs[i].rssi);

    wifi_config_t wc = { .sta = { .ssid = SSID } };
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wc));
    esp_wifi_connect();
    EventBits_t b = xEventGroupWaitBits(eg, GOT_IP | FAIL, pdFALSE, pdFALSE, pdMS_TO_TICKS(60000));
    if (!(b & GOT_IP)) { printf("VX_FAIL no_ip\n"); return; }

    struct addrinfo hints = { .ai_family = AF_INET, .ai_socktype = SOCK_STREAM }, *res = NULL;
    int g = getaddrinfo("example.com", "80", &hints, &res);
    if (g == 0 && res) {
        struct sockaddr_in *a = (struct sockaddr_in *)res->ai_addr;
        printf("VX_DNS_OK example.com " IPSTR "\n", IP2STR((esp_ip4_addr_t *)&a->sin_addr.s_addr));
        freeaddrinfo(res);
    } else printf("VX_DNS_FAIL %d\n", g);

    esp_http_client_config_t hc = { .url = "http://example.com/", .event_handler = http_ev, .timeout_ms = 20000 };
    esp_http_client_handle_t c = esp_http_client_init(&hc);
    r = esp_http_client_perform(c);
    printf("VX_HTTP rc=%s status=%d len=%lld\n", esp_err_to_name(r), esp_http_client_get_status_code(c), (long long)esp_http_client_get_content_length(c));
    esp_http_client_cleanup(c);

    esp_sntp_setoperatingmode(ESP_SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, "pool.ntp.org");
    esp_sntp_init();
    for (int i = 0; i < 40 && sntp_get_sync_status() != SNTP_SYNC_STATUS_COMPLETED; i++) vTaskDelay(pdMS_TO_TICKS(500));
    time_t now; time(&now);
    printf("VX_TIME %lld %s\n", (long long)now, now > 1700000000 ? "OK" : "NOT_SYNCED");

    esp_http_client_config_t hs = { .url = "https://example.com/", .crt_bundle_attach = esp_crt_bundle_attach, .timeout_ms = 30000 };
    c = esp_http_client_init(&hs);
    r = esp_http_client_perform(c);
    printf("VX_HTTPS rc=%s status=%d\n", esp_err_to_name(r), esp_http_client_get_status_code(c));
    esp_http_client_cleanup(c);

    esp_websocket_client_config_t wsc = { .uri = "wss://ws.postman-echo.com/raw", .crt_bundle_attach = esp_crt_bundle_attach, .network_timeout_ms = 30000 };
    esp_websocket_client_handle_t ws = esp_websocket_client_init(&wsc);
    esp_websocket_register_events(ws, WEBSOCKET_EVENT_ANY, ws_ev, NULL);
    esp_websocket_client_start(ws);
    b = xEventGroupWaitBits(eg, WS_UP, pdFALSE, pdFALSE, pdMS_TO_TICKS(60000));
    if (b & WS_UP) {
        esp_websocket_client_send_text(ws, "velxio-hi", 9, pdMS_TO_TICKS(5000));
        xEventGroupWaitBits(eg, WS_ECHO, pdFALSE, pdFALSE, pdMS_TO_TICKS(20000));
    }
    esp_websocket_client_destroy(ws);
    printf("VX_DONE\n");
    for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}

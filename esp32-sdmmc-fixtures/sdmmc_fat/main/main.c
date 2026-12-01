/* SDMMC host fixture: mount FAT on the onboard slot, write + read back a file.
 * Classic ESP32 (AI-Thinker ESP32-CAM): slot 1, 1-bit, CLK14 CMD15 D0=2.
 * ESP32-S3 (Freenove S3-CAM): slot 1, 1-bit, CLK39 CMD38 D0=40. */
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include "esp_vfs_fat.h"
#include "sdmmc_cmd.h"
#include "driver/sdmmc_host.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void app_main(void)
{
    printf("SDF_START\n");
    esp_vfs_fat_sdmmc_mount_config_t mc = {
        .format_if_mount_failed = true, .max_files = 4, .allocation_unit_size = 16 * 1024 };
    sdmmc_host_t host = SDMMC_HOST_DEFAULT();
    host.max_freq_khz = SDMMC_FREQ_DEFAULT;
    sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
    slot.width = 1;
#if CONFIG_IDF_TARGET_ESP32S3
    slot.clk = 39; slot.cmd = 38; slot.d0 = 40;
#endif
    slot.flags |= SDMMC_SLOT_FLAG_INTERNAL_PULLUP;
    sdmmc_card_t *card = NULL;
    esp_err_t r = esp_vfs_fat_sdmmc_mount("/sdcard", &host, &slot, &mc, &card);
    if (r != ESP_OK) {
        printf("SDF_MOUNT_FAIL err=0x%x (%s)\n", r, esp_err_to_name(r));
        for (;;) vTaskDelay(1000);
    }
    printf("SDF_MOUNT_OK name=%s cap_sectors=%llu ssize=%d\n", card->cid.name,
           (unsigned long long)card->csd.capacity, card->csd.sector_size);
    /* A file the host put on the card before boot (sd-files panel). */
    {
        FILE *sf = fopen("/sdcard/seed.txt", "r");
        char sl[64] = {0};
        if (sf) { fgets(sl, sizeof sl, sf); fclose(sf); printf("SDF_SEED '%s'\n", sl); }
        else printf("SDF_SEED_MISSING\n");
    }
    FILE *f = fopen("/sdcard/hello.txt", "w");
    if (!f) { printf("SDF_OPEN_W_FAIL\n"); for (;;) vTaskDelay(1000); }
    fprintf(f, "hello from velxio sd %d\n", 42);
    fclose(f);
    char line[96] = {0};
    f = fopen("/sdcard/hello.txt", "r");
    if (!f) { printf("SDF_OPEN_R_FAIL\n"); for (;;) vTaskDelay(1000); }
    fgets(line, sizeof line, f);
    fclose(f);
    printf("SDF_READ '%s'\n", line);
    printf(strncmp(line, "hello from velxio sd 42", 23) == 0 ? "SDF_RW_OK\n" : "SDF_RW_MISMATCH\n");
    for (;;) vTaskDelay(1000);
}

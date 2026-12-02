# ESP32-S3-CAM board

2 x 8 header: EN, TXD(43), RXD(44), IO19, IO20, IO0, GND, 3V3 / IO41, IO40, IO39, IO38, IO47, IO14, GND, 5V. Camera (OV3660) pins are internal. Source of truth: `frontend/src/data/esp32S3CamHeader.ts`.

Unverified: no schematic of the owner's exact board was found. The SD (38/39/40), camera and RGB LED (GPIO48) assignments come from same-family sources (Prusa-Firmware-ESP32-Cam module_ESP32-S3-CAM.h, vendor pin tables); chip-level functions (UART0 43/44, U1RTS/U1CTS 19/20, strapping pins) are from the ESP32-S3 datasheet.

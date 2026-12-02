# ESP32-S3-CAM board

2 x 8 header: EN, TXD(43), RXD(44), IO19, IO20, IO0, GND, 3V3 / IO41, IO40, IO39, IO38, IO47, IO14, GND, 5V. Camera (OV3660) pins are internal. Source of truth: `frontend/src/data/esp32S3CamHeader.ts`.

## Verification status

Vendor page read (the owner's own link, store.fut-electronics.com, ESP32-S3-CAM N16R8, 920 EGP):
https://store.fut-electronics.com/products/esp32-s3-cam-n16r8-wi-fi-amp-bluetooth-camera-development-board-16mb-flash-8mb-psram

- Camera DVP and SCCB pins: VERIFIED against that page's "Camera Pin Interface" table. XCLK 15, PCLK 13, VSYNC 6, HREF 7, D0..D7 = 11, 9, 8, 10, 12, 18, 17, 16, SCCB SDA 4, SCL 5. Matches the model and fixtures. The page calls this the "documented" design, not a schematic of the exact PCB.
- microSD is 1-bit SDIO: VERIFIED (same page: "1-bit SDIO interface for the microSD card"). Consistent with the three-pin CMD/CLK/D0 model.
- microSD GPIO numbers 38/39/40: STILL UNVERIFIED. The page gives no SD pin numbers. Source of the numbers is same-family firmware (Prusa-Firmware-ESP32-Cam module_ESP32-S3-CAM.h).
- Camera sensor: the page lists the OV3660 module in the package contents but says the sensor marking could not be confirmed from photos. Treat OV3660 as the owner's statement.
- RGB LED on GPIO48: STILL UNVERIFIED for this board. The page says only "RGB LED / status LED depending on board configuration".
- Power pad name 5V vs VIN: STILL UNVERIFIED. The page does not describe the header. The header layout comes from the owner's photo.
- Chip-level functions (UART0 43/44, U1RTS/U1CTS 19/20, strapping pins): from the ESP32-S3 datasheet, not re-read here.
- No schematic or pinout download exists on the vendor page.

DevKitC-1 (https://store.fut-electronics.com/products/esp32-s3-devkitc-1-copy, a clone sold as "ESP32-S3-1N16R8"): the page links a pinout image,
https://cdn.shopify.com/s/files/1/0672/9409/files/esp32-s3-devkitc-1-clone-pinout.jpg?v=1742946710 (VCC-GND Studio YD-ESP32-S3, via mischianti.org), and a photo,
https://cdn.shopify.com/s/files/1/0672/9409/files/ESP32-S3-DevKitC-1-clone-schematic.jpg?v=1742946733 (annotated photo, not a schematic).
Read from the pinout: WS2812 RGB on GPIO48, 5V pad, TX/RX = GPIO43/44, GPIO38 labelled built-in LED, two USB-C ports (CH343P UART, native USB).

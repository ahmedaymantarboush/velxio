/**
 * ESP32-S3-CAM N16R8 header, single source of truth (top to bottom).
 * To change the layout edit these lists, then regenerate the art:
 *   python3 scripts/gen-esp32-s3-cam-svg.py public/boards/esp32-s3-cam.svg
 * (the script keeps the same lists; the test checks the SVG labels agree).
 *
 * Layout: 2 x 10 header, as printed on the product photo of
 * store.fut-electronics.com "ESP32-S3-CAM N16R8" (left 3V3 GND IO0 IO4 IO5 IO6
 * IO6 IO7 IO10 3V3, right IO48 IO47 IO38 IO39 IO40 IO41 IO42 RXD TXD GND).
 * The photo prints IO6 twice. The 7th left pad is UNVERIFIED: per the owner it
 * is set to IO6 (pad '6.1', GPIO6, same net as the 6th) until he reads it off
 * the physical board. To fix it change '6.1' here (and in SILK) and 'IO6' (7th
 * entry of L) in scripts/gen-esp32-s3-cam-svg.py, then regenerate the SVG.
 * The header pads IO4, IO5, IO6, IO7, IO10 are the camera SIOD/SIOC/VSYNC/HREF/Y5
 * GPIOs and IO38/IO39/IO40 the SD_MMC CMD/CLK/D0 GPIOs (Fut page camera table):
 * a pad is the same copper as the internal signal, so a part wired to it loads
 * the camera/SD line.
 * Pad names: bare GPIO number, TX/RX, power pads with a ".1" suffix when repeated.
 */
export const ESP32_S3_CAM_LEFT = ['3V3', 'GND', '0', '4', '5', '6', '6.1', '7', '10', '3V3.1'] as const;
export const ESP32_S3_CAM_RIGHT = ['48', '47', '38', '39', '40', '41', '42', 'RX', 'TX', 'GND.1'] as const;
/** What the silkscreen shows for a pad (the photo's labels). */
export const ESP32_S3_CAM_SILK: Record<string, string> = {
  '3V3.1': '3V3', 'GND.1': 'GND', RX: 'RXD', TX: 'TXD', '6.1': 'IO6',
  '0': 'IO0', '4': 'IO4', '5': 'IO5', '6': 'IO6', '7': 'IO7', '10': 'IO10',
  '48': 'IO48', '47': 'IO47', '38': 'IO38', '39': 'IO39', '40': 'IO40', '41': 'IO41', '42': 'IO42',
};
/** GPIOs on header pads, for the bus tables. */
export const ESP32_S3_CAM_HEADER_GPIOS = [0, 4, 5, 6, 7, 10, 38, 39, 40, 41, 42, 43, 44, 47, 48] as const;
/** Board size and pad geometry in px (5 px/mm). Columns 25.6 mm apart. */
export const ESP32_S3_CAM_GEOMETRY = { w: 140, h: 210, xL: 6, xR: 134, y0: 60, dy: 12.7 } as const;

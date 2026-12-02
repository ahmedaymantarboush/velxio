/**
 * ESP32-S3-CAM N16R8 header, single source of truth (top to bottom).
 * To change the layout edit these lists, then regenerate the art:
 *   python3 scripts/gen-esp32-s3-cam-svg.py public/boards/esp32-s3-cam.svg
 * (the script keeps the same lists; the test checks the SVG labels agree).
 *
 * Layout: 2 x 8 header, read off the owner's photo of his physical board
 * (sent Dec 2, 2026): left EN TXD RXD IO19 IO20 IO0 GND 3V3, right IO41 IO40
 * IO39 IO38 IO47 IO14 GND 5V. This replaces the earlier 2 x 10 layout taken
 * from a store photo (a different board revision). The camera GPIOs (4, 5, 6,
 * 7, 8-13, 15-18) are NOT on the header; IO38/IO39/IO40 are both header pads
 * and the SD_MMC CMD/CLK/D0 lines, so a part wired to them loads the SD bus.
 * Pad names: bare GPIO number, TX/RX, EN, 5V, power pads with a ".1" suffix when repeated.
 */
export const ESP32_S3_CAM_LEFT = ['EN', 'TX', 'RX', '19', '20', '0', 'GND', '3V3'] as const;
export const ESP32_S3_CAM_RIGHT = ['41', '40', '39', '38', '47', '14', 'GND.1', '5V'] as const;
/** What the silkscreen shows for a pad (the photo's labels). */
export const ESP32_S3_CAM_SILK: Record<string, string> = {
  'GND.1': 'GND', RX: 'RXD', TX: 'TXD',
  '19': 'IO19', '20': 'IO20', '0': 'IO0', '14': 'IO14',
  '41': 'IO41', '40': 'IO40', '39': 'IO39', '38': 'IO38', '47': 'IO47',
};
/** GPIOs on header pads, for the bus tables. */
export const ESP32_S3_CAM_HEADER_GPIOS = [0, 14, 19, 20, 38, 39, 40, 41, 43, 44, 47] as const;
/** Board size and pad geometry in px (5 px/mm). Columns 25.6 mm apart. */
export const ESP32_S3_CAM_GEOMETRY = { w: 140, h: 210, xL: 9, xR: 131, y0: 92, dy: 13.8 } as const;

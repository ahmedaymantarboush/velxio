/**
 * esp32-s3-cam: ESP32-S3-CAM N16R8 sold by Fut Electronics (2 x 10 header).
 *
 * Sources: header labels from the store product photo (IO6 printed twice, so
 * the 7th left pad is set to IO6 by the owner); camera map and "8-bit DVP + 1-bit
 * SDIO" from the store page text; SD GPIOs 38/39/40 from the same board family
 * (Prusa-Firmware-ESP32-Cam module_ESP32-S3-CAM.h).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BOARD_KIND_FQBN, BOARD_KIND_LABELS, BOARD_ONBOARD_LEDS, BOARD_SUPPORTS_ESPIDF } from '../types/board';
import { boardPinToNumber } from '../utils/boardPinMapping';
import { BOARD_SIZE } from '../utils/boardGeometry';
import { effectiveBoardOptions, esp32ChipOf, boardSupportsOpiPsram } from '../types/boardOptions';
import { toQemuBoardType } from '../simulation/Esp32Bridge';
import { getBuiltInSd } from '../lib/builtInSd';
import { OSS_BOARD_PIN_TABLES } from '../simulation/buses/boardPinTables';

// Fut store page + module_ESP32-S3-CAM.h camera map (internal, not on the header).
const CAM: Record<string, number> = {
  SIOD: 4, SIOC: 5, VSYNC: 6, HREF: 7, XCLK: 15, PCLK: 13,
  Y2: 11, Y3: 9, Y4: 8, Y5: 10, Y6: 12, Y7: 18, Y8: 17, Y9: 16,
};
import { ESP32_S3_CAM_LEFT, ESP32_S3_CAM_RIGHT, ESP32_S3_CAM_SILK } from '../data/esp32S3CamHeader';
const LEFT = [...ESP32_S3_CAM_LEFT] as string[];
const RIGHT = [...ESP32_S3_CAM_RIGHT] as string[];

describe('esp32-s3-cam catalog entry', () => {
  it('is a registered S3 board with the generic S3 FQBN and octal PSRAM by default', () => {
    expect(BOARD_KIND_LABELS['esp32-s3-cam']).toMatch(/S3-CAM/);
    expect(BOARD_KIND_FQBN['esp32-s3-cam']).toBe('esp32:esp32:esp32s3');
    expect(esp32ChipOf('esp32-s3-cam')).toBe('esp32-s3');
    expect(toQemuBoardType('esp32-s3-cam')).toBe('esp32-s3');
    expect(BOARD_SUPPORTS_ESPIDF.has('esp32-s3-cam')).toBe(true);
    expect(boardSupportsOpiPsram('esp32-s3-cam')).toBe(true);
    expect(effectiveBoardOptions('esp32-s3-cam', undefined).psram).toBe('opi');
    // The plain DevKit keeps its own default.
    expect(effectiveBoardOptions('esp32-s3', undefined).psram).not.toBe('opi');
  });

  it('has the RGB LED on GPIO48', () => {
    expect(BOARD_ONBOARD_LEDS['esp32-s3-cam']).toEqual([{ id: 'rgb', kind: 'ws2812', pin: 48 }]);
  });

  it('has 10 + 10 pads; the unverified 7th left pad is set to IO6 (GPIO6, same net as the 6th)', () => {
    expect(LEFT).toHaveLength(10);
    expect(RIGHT).toHaveLength(10);
    expect(LEFT[5]).toBe('6');
    expect(LEFT[6]).toBe('6.1');
    expect(boardPinToNumber('esp32-s3-cam', '6.1')).toBe(6);
  });

  it('resolves header pads to the real GPIOs', () => {
    for (const n of [...LEFT, ...RIGHT]) {
      const v = boardPinToNumber('esp32-s3-cam', n);
      if (/^(3V3|GND)/.test(n)) expect(v).toBe(-1);
      else if (n === 'TX') expect(v).toBe(43);
      else if (n === 'RX') expect(v).toBe(44);
      else expect(v).toBe(Math.trunc(Number(n)));
    }
  });

  it('header pads that share a GPIO with the camera or the SD slot are the same GPIO', () => {
    const pads = new Set([...LEFT, ...RIGHT]);
    const sharedCam = Object.values(CAM).filter((g) => pads.has(String(g))).sort((a, b) => a - b);
    expect(sharedCam).toEqual([4, 5, 6, 7, 10]);
    for (const g of ['38', '39', '40']) expect(pads.has(g)).toBe(true);
    expect(new Set(Object.values(CAM)).size).toBe(14);
  });

  it('has a pin table and a board size', () => {
    expect(OSS_BOARD_PIN_TABLES['esp32-s3-cam']).toBeDefined();
    expect(BOARD_SIZE['esp32-s3-cam']).toEqual({ w: 140, h: 210 });
  });
});

describe('esp32-s3-cam art', () => {
  const svg = readFileSync(resolve(__dirname, '../../public/boards/esp32-s3-cam.svg'), 'utf8');
  it('is 140 x 210 and carries the OV3660, the SD socket and the header labels in order', () => {
    expect(svg).toContain('width="140" height="210"');
    expect(svg).toContain('OV3660');
    expect(svg).toContain('id="sd-slot"');
    const labels = [...svg.matchAll(/font-size="5.2" fill="#f2f2f2" text-anchor="(start|end)">([^<]+)</g)];
    const silk = (n: string) => ESP32_S3_CAM_SILK[n] ?? n;
    expect(labels.filter((m) => m[1] === 'start').map((m) => m[2])).toEqual(LEFT.map(silk));
    expect(labels.filter((m) => m[1] === 'end').map((m) => m[2])).toEqual(RIGHT.map(silk));
  });
});

describe('microSD slots', () => {
  it('ESP32-CAM: SD_MMC copper, modelled as card-side SPI (CLK 14, CMD/MOSI 15, DAT0/MISO 2, DAT3/CS 13)', () => {
    expect(getBuiltInSd('esp32-cam')).toEqual({ bus: 'spi', csPin: 13, sck: 14, mosi: 15, miso: 2 });
  });
  it('ESP32-S3-CAM: SD_MMC 1-bit only (CMD 38, CLK 39, D0 40); no SPI view because DAT3 has no GPIO', () => {
    expect(getBuiltInSd('esp32-s3-cam')).toEqual({ bus: 'sdmmc' });
  });
  it('boards without a slot report none', () => {
    expect(getBuiltInSd('esp32')).toBeUndefined();
    expect(getBuiltInSd('esp32-s3')).toBeUndefined();
  });
  it('both camera boards show the socket in their art', () => {
    const cam = readFileSync(resolve(__dirname, '../../public/boards/esp32-cam.svg'), 'utf8');
    expect(cam).toContain('id="sd-slot"');
  });
});

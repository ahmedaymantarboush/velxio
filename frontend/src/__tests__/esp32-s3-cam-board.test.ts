/**
 * esp32-s3-cam: Freenove ESP32-S3-WROOM CAM (N16R8 + OV2640).
 *
 * Source of every number: Freenove's pinout image
 * (github.com/Freenove/Freenove_ESP32_S3_WROOM_Board, ESP32S3_Pinout.png) and
 * the "Cam Pin" table in docs.freenove.com/projects/fnk0085 (C/Preface).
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

// Freenove "Cam Pin" table.
const CAM: Record<string, number> = {
  SIOD: 4, SIOC: 5, VSYNC: 6, HREF: 7, XCLK: 15, PCLK: 13,
  Y2: 11, Y3: 9, Y4: 8, Y5: 10, Y6: 12, Y7: 18, Y8: 17, Y9: 16,
};
const LEFT = ['3V3','EN','4','5','6','7','15','16','17','18','8','3','46','9','10','11','12','13','14','5V'];
const RIGHT = ['TX','RX','1','2','42','41','40','39','38','37','36','35','0','45','48','47','21','20','19','GND'];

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

  it('has the WS2812 on GPIO48', () => {
    expect(BOARD_ONBOARD_LEDS['esp32-s3-cam']).toEqual([{ id: 'rgb', kind: 'ws2812', pin: 48 }]);
  });

  it('resolves header pads to the Freenove GPIOs', () => {
    for (const n of [...LEFT, ...RIGHT]) {
      const v = boardPinToNumber('esp32-s3-cam', n);
      if (['3V3', '5V', 'GND', 'EN'].includes(n)) expect(v).toBe(-1);
      else if (n === 'TX') expect(v).toBe(43);
      else if (n === 'RX') expect(v).toBe(44);
      else expect(v).toBe(Number(n));
    }
  });

  it('exposes every camera GPIO on the header (they are the pads the OV2640 uses)', () => {
    const pads = new Set([...LEFT, ...RIGHT]);
    for (const gpio of Object.values(CAM)) expect(pads.has(String(gpio))).toBe(true);
    expect(new Set(Object.values(CAM)).size).toBe(14);
  });

  it('has a pin table and a board size', () => {
    expect(OSS_BOARD_PIN_TABLES['esp32-s3-cam']).toBeDefined();
    expect(BOARD_SIZE['esp32-s3-cam']).toEqual({ w: 139, h: 284 });
  });
});

describe('esp32-s3-cam art', () => {
  const svg = readFileSync(resolve(__dirname, '../../public/boards/esp32-s3-cam.svg'), 'utf8');
  it('is 139 x 284 and carries the OV2640, the SD socket and the header labels in order', () => {
    expect(svg).toContain('width="139" height="284"');
    expect(svg).toContain('OV2640');
    expect(svg).toContain('id="sd-slot"');
    const labels = [...svg.matchAll(/font-size="5.6" fill="#f2f2f2" text-anchor="(start|end)">([^<]+)</g)];
    expect(labels.filter((m) => m[1] === 'start').map((m) => m[2])).toEqual(LEFT);
    expect(labels.filter((m) => m[1] === 'end').map((m) => m[2])).toEqual(RIGHT);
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

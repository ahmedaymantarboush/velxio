/**
 * Multi-part ESP-IDF firmware upload: mergeFirmwareParts, guessOffsetForName,
 * parseFlasherArgs. Uses the real ledc_motor app from the fixtures as the
 * app part; bootloader and partition table parts are synthetic stubs (their
 * content is not executed in these tests).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  mergeFirmwareParts,
  guessOffsetForName,
  parseFlasherArgs,
  APP_OFFSET,
} from '../utils/espFirmwareImage';

const OUT = resolve(__dirname, '../../../esp32s3-i2s-fixtures/out');
const have = existsSync(resolve(OUT, 'ledc_motor.app.bin'));
const d = describe.skipIf(!have);

const bootloaderPart = (family: 'esp32' | 'esp32-s3') => ({
  name: 'bootloader.bin',
  offset: family === 'esp32' ? 0x1000 : 0x0,
  data: (() => {
    const b = new Uint8Array(0x7000).fill(0xff);
    b[0] = 0xe9;
    return b;
  })(),
});
const ptablePart = () => ({
  name: 'partition-table.bin',
  offset: 0x8000,
  data: (() => {
    const b = new Uint8Array(0xc00).fill(0);
    b[0] = 0xaa;
    b[1] = 0x50;
    return b;
  })(),
});
const appPart = () => ({
  name: 'ledc_motor.bin',
  offset: APP_OFFSET,
  data: new Uint8Array(readFileSync(resolve(OUT, 'ledc_motor.app.bin'))),
});

d('mergeFirmwareParts (ESP32-S3, real app)', () => {
  it('merges bootloader + partitions + app into one image at offset 0', () => {
    const r = mergeFirmwareParts([appPart(), ptablePart(), bootloaderPart('esp32-s3')], 'esp32-s3');
    expect(r.image[0]).toBe(0xe9); // bootloader first
    expect(r.image[0x8000]).toBe(0xaa);
    expect(r.image[0x8001]).toBe(0x50);
    expect(r.image[APP_OFFSET]).toBe(0xe9);
    // Gap between bootloader end and partition table is 0xFF-filled
    expect(r.image[0x7001]).toBe(0xff);
    expect(r.lines).toHaveLength(3);
    expect(r.message).toMatch(/3 firmware files merged/);
  });

  it('keeps an extra part (ota_data_initial) past the app', () => {
    const ota = { name: 'ota_data_initial.bin', offset: 0x150000, data: new Uint8Array(0x2000).fill(7) };
    const r = mergeFirmwareParts([appPart(), ptablePart(), bootloaderPart('esp32-s3'), ota], 'esp32-s3');
    expect(r.image[0x150000]).toBe(7);
    expect(r.lines).toHaveLength(4);
  });

  it('refuses overlapping parts', () => {
    const dup = { name: 'second.bin', offset: 0x8100, data: new Uint8Array(0x100) };
    expect(() => mergeFirmwareParts([appPart(), ptablePart(), bootloaderPart('esp32-s3'), dup], 'esp32-s3'))
      .toThrow(/overlaps/);
  });

  it('refuses a set with no partition table', () => {
    expect(() => mergeFirmwareParts([appPart(), bootloaderPart('esp32-s3')], 'esp32-s3'))
      .toThrow(/partition table at 0x8000/);
  });

  it('refuses a set with no bootloader', () => {
    expect(() => mergeFirmwareParts([appPart(), ptablePart()], 'esp32-s3'))
      .toThrow(/No bootloader/);
  });

  it('refuses an app built for another chip', () => {
    // ledc_motor is an S3 build; merging it for a classic esp32 must fail
    // at the chip-id check, not boot-garbage later.
    expect(() => mergeFirmwareParts([appPart(), ptablePart(), bootloaderPart('esp32')], 'esp32'))
      .toThrow(/built for/);
  });

  it('refuses a wrong app offset', () => {
    const bad = { ...appPart(), offset: 0x20000 };
    expect(() => mergeFirmwareParts([bad, ptablePart(), bootloaderPart('esp32-s3')], 'esp32-s3'))
      .toThrow(/No app at 0x10000/);
  });
});

describe('guessOffsetForName', () => {
  it('knows the standard idf build outputs', () => {
    expect(guessOffsetForName('bootloader.bin', 'esp32-s3')).toBe(0x0);
    expect(guessOffsetForName('bootloader.bin', 'esp32')).toBe(0x1000);
    expect(guessOffsetForName('partition-table.bin', 'esp32-s3')).toBe(0x8000);
    expect(guessOffsetForName('ota_data_initial.bin', 'esp32-s3')).toBe(0xd000);
    expect(guessOffsetForName('ledc_motor.bin', 'esp32-s3')).toBe(APP_OFFSET);
    expect(guessOffsetForName('flasher_args.json', 'esp32-s3')).toBeNull();
  });
});

describe('parseFlasherArgs', () => {
  it('reads flash_files offsets (hex keys)', () => {
    const json = JSON.stringify({
      build_dir: 'build',
      flash_files: {
        '0x0': 'bootloader/bootloader.bin',
        '0x8000': 'partition_table/partition-table.bin',
        '0x10000': 'ledc_motor.bin',
      },
    });
    expect(parseFlasherArgs(json)).toEqual([
      { name: 'bootloader.bin', offset: 0 },
      { name: 'partition-table.bin', offset: 0x8000 },
      { name: 'ledc_motor.bin', offset: 0x10000 },
    ]);
  });

  it('returns null for other JSON and for non-JSON', () => {
    expect(parseFlasherArgs('{"a": 1}')).toBeNull();
    expect(parseFlasherArgs('not json')).toBeNull();
  });
});

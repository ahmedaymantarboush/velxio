/**
 * The keyless ESP32 web flasher (lib/espWebFlasher.ts), driven through the
 * REAL esptool-js against a fake CH340-connected ESP32-S3 ROM (see
 * helpers/fakeEspSerial.ts). The firmware is the real compiled
 * ledc_motor.flash.bin fixture (merged image, bootloader at 0x0).
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEspWebFlasher,
  md5Hex,
  trimTrailingErased,
  validateMergedImage,
  ESP_BOARD_CHIPS,
} from '../lib/espWebFlasher';
import { isNotInBootloaderError, type WebFlashProgress } from '../lib/proWebFlash';
import { FakeEspChip, FakeSerialPort } from './helpers/fakeEspSerial';

const FIXTURE = path.resolve(__dirname, '../../../esp32s3-i2s-fixtures/out/ledc_motor.flash.bin');
const image = new Uint8Array(readFileSync(FIXTURE));
const b64 = Buffer.from(image).toString('base64');

function rig(chipOpts = {}) {
  const chip = new FakeEspChip(chipOpts);
  const port = new FakeSerialPort(chip);
  const flasher = createEspWebFlasher({ getSerial: () => ({ requestPort: async () => port }) });
  const progress: WebFlashProgress[] = [];
  const req = (over: Record<string, unknown> = {}) => ({
    boardId: 'b1',
    boardKind: 'esp32-s3-cam',
    binaryBase64: b64,
    onProgress: (p: WebFlashProgress) => progress.push(p),
    signal: new AbortController().signal,
    ...over,
  });
  return { chip, port, flasher, progress, req };
}

describe('espWebFlasher helpers', () => {
  it('md5Hex matches node crypto on odd sizes', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 70000]) {
      const d = new Uint8Array(n).map((_, i) => (i * 31 + 7) & 255);
      expect(md5Hex(d)).toBe(createHash('md5').update(d).digest('hex'));
    }
  });

  it('accepts the real S3 merged image', () => {
    expect(() => validateMergedImage(image, ESP_BOARD_CHIPS['esp32-s3-cam'])).not.toThrow();
  });

  it('refuses an app-only image (would overwrite the bootloader)', () => {
    const app = image.slice(0x10000);
    expect(() => validateMergedImage(app, ESP_BOARD_CHIPS['esp32-s3-cam'])).toThrow(/too small|merged flash image/);
    const fake = new Uint8Array(0x20000);
    fake[0] = 0xe9;
    fake[12] = 9;
    expect(() => validateMergedImage(fake, ESP_BOARD_CHIPS['esp32-s3-cam'])).toThrow(/partition table/);
  });

  it('refuses an image for another chip', () => {
    expect(() => validateMergedImage(image, ESP_BOARD_CHIPS['esp32-c3'])).toThrow(/another chip/);
    expect(() => validateMergedImage(image, ESP_BOARD_CHIPS['esp32'])).toThrow(/no bootloader header/);
  });

  it('trims the 0xFF tail to a 4 KB sector, keeping every programmed byte', () => {
    const t = trimTrailingErased(image);
    expect(t.length).toBeLessThan(image.length);
    expect(t.length % 4096).toBe(0);
    expect(t.every((b, i) => b === image[i])).toBe(true);
    expect(image.subarray(t.length).every((b) => b === 0xff)).toBe(true);
  });

  it('serves the S3 boards, not the Nano ESP32 (DFU) or AVR', () => {
    const f = createEspWebFlasher({ getSerial: () => ({ requestPort: async () => ({}) }) });
    expect(f.available('esp32-s3-cam')).toBe(true);
    expect(f.available('esp32-s3')).toBe(true);
    expect(f.available('arduino-nano-esp32')).toBe(false);
    expect(f.available('arduino-uno')).toBe(false);
    expect(createEspWebFlasher({ getSerial: () => undefined }).available('esp32-s3-cam')).toBe(false);
  });
});

describe('espWebFlasher against a fake ESP32-S3 on a CH340', () => {
  it('connects, uploads the stub, speeds up, writes and verifies ledc_motor.flash.bin', async () => {
    const { chip, port, flasher, progress, req } = rig();
    await flasher.preparePort!('esp32-s3-cam');
    const res = await flasher.flash(req());

    expect(res.chipName).toBe('ESP32-S3');
    // Reset: DTR/RTS pulsed, chip entered the ROM downloader.
    expect(chip.log[0]).toBe('reset: download mode');
    expect(chip.log).toContain('SYNC');
    expect(chip.log).toContain('STUB_RUN');
    // The S3 ROM faults on ESP32 eFuse addresses; esptool-js main() would read one.
    expect(chip.log).not.toContain('BAD_S3_REG_READ');
    expect(chip.stubUploads.length).toBeGreaterThan(0);
    // ROM at 115200, stub at 460800.
    expect(port.opens.slice(0, 2)).toEqual([115200, 460800]);
    expect(chip.log.some((l) => l === 'CHANGE_BAUD 460800')).toBe(true);
    // Written at 0x0, compressed.
    expect(chip.log.some((l) => l.startsWith('DEFL_BEGIN off=0x0 '))).toBe(true);
    const wrote = chip.log.find((l) => l.startsWith('WROTE'))!;
    const size = Number(/WROTE (\d+)/.exec(wrote)![1]);
    const flashed = chip.flash.subarray(0, size);
    // Header: flash mode and frequency kept (DIO, 80m), size patched to 16MB.
    expect(flashed[2]).toBe(image[2]);
    expect(flashed[3] & 0x0f).toBe(image[3] & 0x0f);
    expect(flashed[3] & 0xf0).toBe(0x40);
    // Everything after the header (except sha256 that esptool-js refreshes) is the firmware.
    expect(Buffer.from(flashed.subarray(0x10000)).equals(Buffer.from(image.subarray(0x10000, size)))).toBe(true);
    expect(Buffer.from(flashed.subarray(0x8000, 0x9000)).equals(Buffer.from(image.subarray(0x8000, 0x9000)))).toBe(true);
    // The partition table and app are intact; flash beyond the image is untouched.
    expect(chip.flash[size + 10]).toBe(0xff);
    // After the write the board is hard-reset into the app (GPIO0 high).
    expect(chip.log[chip.log.length - 1]).toBe('reset: app boot');
    expect(port.closed).toBe(true);
    // Progress reached 100 and verified.
    expect(progress.some((p) => p.phase === 'writing' && p.pct === 100)).toBe(true);
    expect(progress.map((p) => p.line ?? '').join('\n')).toMatch(/verified/);
  });

  it('asks for the port itself when preparePort was not called', async () => {
    const { flasher, req } = rig();
    const res = await flasher.flash(req());
    expect(res.chipName).toBe('ESP32-S3');
  });

  it('erase-all wipes the chip before writing', async () => {
    const { chip, flasher, req } = rig();
    chip.flash.fill(0x00, 0x400000, 0x401000);
    await flasher.flash(req({ eraseAll: true }));
    expect(chip.log).toContain('ERASE_FLASH');
    expect(chip.flash[0x400000]).toBe(0xff);
  });

  it('a board that never reaches the bootloader raises the bootloader hint', async () => {
    const { flasher, req } = rig({ dead: true });
    const err = await flasher.flash(req()).catch((e) => e);
    expect(isNotInBootloaderError(err)).toBe(true);
    expect(String(err.message)).toMatch(/BOOT/);
  }, 60000);

  it('refuses before touching the chip when the chip is not an S3', async () => {
    const { chip, flasher, req } = rig({ magic: 0x00f01d83 }); // ESP32 magic
    const err = await flasher.flash(req()).catch((e) => e);
    expect(String(err.message)).toMatch(/connected chip is an ESP32/);
    expect(chip.log.some((l) => l.startsWith('DEFL_BEGIN'))).toBe(false);
  });

  it('refuses a bad image without resetting the board', async () => {
    const { chip, port, flasher, req } = rig();
    const app = Buffer.from(image.slice(0x10000)).toString('base64');
    await expect(flasher.flash(req({ binaryBase64: app }))).rejects.toThrow(/Nothing was written|too small/);
    expect(port.opens.length).toBe(0);
    expect(chip.log.length).toBe(0);
  });
});

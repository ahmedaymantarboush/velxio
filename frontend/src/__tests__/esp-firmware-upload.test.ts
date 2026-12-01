/**
 * Uploading prebuilt firmware to an ESP32-S3 board, with real builds from
 * esp32s3-i2s-fixtures/out (ledc_motor: .flash.bin merged, .app.bin app-only).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readFirmwareFile, binaryToIntelHex } from '../utils/firmwareLoader';
import { intelHexToBinary } from '../utils/espFirmwareImage';

const OUT = resolve(__dirname, '../../../esp32s3-i2s-fixtures/out');
const have = existsSync(resolve(OUT, 'ledc_motor.flash.bin'));
const d = describe.skipIf(!have);

const load = (n: string) => new Uint8Array(readFileSync(resolve(OUT, n)));
const fileOf = (name: string, bytes: Uint8Array | string) => new File([bytes as BlobPart], name);
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const trim = (b: Uint8Array) => {
  let n = b.length;
  while (n > 0 && b[n - 1] === 0xff) n--;
  return b.subarray(0, n);
};

d('ESP32-S3 firmware upload (real builds)', () => {
  it('merged .bin is passed through unchanged', async () => {
    const flash = load('ledc_motor.flash.bin');
    const r = await readFirmwareFile(fileOf('ledc_motor.flash.bin', flash), 'esp32-s3-cam');
    expect(Buffer.from(unb64(r.program)).equals(Buffer.from(flash))).toBe(true);
    expect(r.message).toMatch(/Merged flash image/);
  });

  it('app-only .bin becomes a bootable image: bootloader+ptable+app at 0x10000', async () => {
    const flash = load('ledc_motor.flash.bin');
    const app = load('ledc_motor.app.bin');
    const r = await readFirmwareFile(fileOf('ledc_motor.bin', app), 'esp32-s3-cam');
    const out = unb64(r.program);
    expect(r.message).toMatch(/App-only/);
    expect(Buffer.from(trim(out.subarray(0x10000))).equals(Buffer.from(trim(app)))).toBe(true);
    // Same bootloader and partition table as the fixture's own build.
    expect(Buffer.from(out.subarray(0, 0x9000)).equals(Buffer.from(flash.subarray(0, 0x9000)))).toBe(true);
    expect(out[0x8000]).toBe(0xaa);
  });

  it('.hex of a merged image (base 0) and of an app (base 0x10000)', async () => {
    const flash = trim(load('ledc_motor.flash.bin'));
    const app = load('ledc_motor.app.bin');
    const hexMerged = binaryToIntelHex(flash);
    expect(Buffer.from(intelHexToBinary(hexMerged).data).equals(Buffer.from(flash))).toBe(true);
    const rm = await readFirmwareFile(fileOf('a.hex', hexMerged), 'esp32-s3');
    expect(Buffer.from(unb64(rm.program)).equals(Buffer.from(flash))).toBe(true);

    const hexApp = binaryToIntelHex(app, 0x10000);
    const parsed = intelHexToBinary(hexApp);
    expect(parsed.base).toBe(0x10000);
    const ra = await readFirmwareFile(fileOf('app.hex', hexApp), 'esp32-s3');
    const out = unb64(ra.program);
    expect(Buffer.from(trim(out.subarray(0x10000))).equals(Buffer.from(trim(app)))).toBe(true);
  });

  it('rejects: ELF, wrong chip, junk, bad checksum, odd address', async () => {
    await expect(readFirmwareFile(fileOf('x.elf', load('ledc_motor.elf')), 'esp32-s3-cam')).rejects.toThrow(/not bootable/);
    const c3 = load('ledc_motor.app.bin').slice();
    c3[12] = 5; // chip id C3
    await expect(readFirmwareFile(fileOf('x.bin', c3), 'esp32-s3-cam')).rejects.toThrow(/esp32-c3/);
    await expect(readFirmwareFile(fileOf('x.bin', new Uint8Array(64).fill(7)), 'esp32-s3')).rejects.toThrow(/Unrecognised/);
    await expect(readFirmwareFile(fileOf('bootloader.bin', load('ledc_motor.app.bin')), 'esp32-s3')).rejects.toThrow(/bootloader or partition/);
    await expect(readFirmwareFile(fileOf('x.hex', ':10000000AA\n:00000001FF\n'), 'esp32-s3')).rejects.toThrow();
    const odd = ':02000004002 0CA\n'.replace(' ', '');
    await expect(readFirmwareFile(fileOf('x.hex', odd + ':0100000011EE\n:00000001FF\n'), 'esp32-s3')).rejects.toThrow(/0x200000|checksum|starts at/);
  });
});

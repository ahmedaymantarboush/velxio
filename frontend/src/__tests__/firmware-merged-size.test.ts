/**
 * The merged-image size the upload notice reports and the one the firmware
 * details card shows must be the same number: the image's length, gaps
 * between the parts included, not the sum of the parts.
 */
import { describe, it, expect } from 'vitest';
import { readFirmwareParts } from '../utils/firmwareLoader';

const fileOf = (name: string, bytes: Uint8Array) => new File([bytes as BlobPart], name);

describe('readFirmwareParts image size', () => {
  it('reports the merged image length, which is larger than the sum of the parts', async () => {
    const boot = new Uint8Array(0x4000).fill(0xff); boot[0] = 0xe9;
    const ptable = new Uint8Array(0xc00); ptable[0] = 0xaa; ptable[1] = 0x50;
    const app = new Uint8Array(0x5000).fill(0x11); app[0] = 0xe9; app[12] = 9; app[13] = 0; // ESP32-S3
    const result = await readFirmwareParts(
      [fileOf('bootloader.bin', boot), fileOf('partition-table.bin', ptable), fileOf('app.bin', app)],
      'esp32-s3',
      { 'bootloader.bin': 0, 'partition-table.bin': 0x8000, 'app.bin': 0x10000 },
    );
    const sum = result.parts.reduce((n, p) => n + p.size, 0);
    expect(sum).toBe(0x4000 + 0xc00 + 0x5000);
    expect(result.imageSize).toBe(0x10000 + 0x5000);
    expect(result.imageSize).toBeGreaterThan(sum);
    // The program handed to the board is exactly that many bytes...
    expect(Buffer.from(result.program, 'base64').length).toBe(result.imageSize);
    // ...and the notice quotes the same figure.
    expect(result.message).toContain(`${(result.imageSize / 1024).toFixed(1)} KB total`);
  });
});

/**
 * Prebuilt ESP32 firmware upload: work out what the user gave us and turn it
 * into the flash image the emulator (and the web flasher) expects, a merged
 * image that starts at flash offset 0.
 *
 * Accepted:
 *  - merged flash image (.bin): bootloader, partition table at 0x8000, app.
 *  - app-only image (.bin, what `idf.py build` writes as <project>.bin, header
 *    byte 0xE9): placed at 0x10000 behind a stock S3 bootloader + partition table.
 *  - Intel HEX: converted to binary using its addresses. Lowest address 0 means
 *    a merged image, 0x10000 an app, anything else is refused.
 *  - ELF: not bootable (needs elf2image); refused with a hint.
 */
import { ESP_S3_BOOT_TEMPLATE_B64 } from './espS3BootTemplate';

export const APP_OFFSET = 0x10000;
const PTABLE_OFFSET = 0x8000;
/** Image chip ids in the extended header (offset 12). */
const CHIP_ID: Record<string, number> = { esp32: 0, 'esp32-s2': 2, 'esp32-c3': 5, 'esp32-s3': 9 };

export type EspFamily = 'esp32' | 'esp32-s3' | 'esp32-c3';

export interface EspImageResult {
  /** Flat flash image starting at flash offset 0 (trailing 0xFF kept as given). */
  image: Uint8Array;
  kind: 'merged' | 'app';
  message: string;
}

export function intelHexToBinary(text: string): { data: Uint8Array; base: number } {
  const chunks: { addr: number; bytes: number[] }[] = [];
  let upper = 0;
  let sawEof = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] !== ':') throw new Error('Not an Intel HEX file (line does not start with ":").');
    const bytes: number[] = [];
    for (let i = 1; i + 1 < line.length; i += 2) bytes.push(parseInt(line.slice(i, i + 2), 16));
    if (bytes.some((b) => Number.isNaN(b)) || bytes.length < 5) throw new Error('Corrupt Intel HEX record.');
    const len = bytes[0];
    if (bytes.length !== len + 5) throw new Error('Corrupt Intel HEX record (length mismatch).');
    if (bytes.reduce((a, b) => (a + b) & 0xff, 0) !== 0) throw new Error('Intel HEX checksum error.');
    const addr = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];
    const payload = bytes.slice(4, 4 + len);
    if (type === 0) chunks.push({ addr: upper + addr, bytes: payload });
    else if (type === 1) {
      sawEof = true;
      break;
    } else if (type === 2) upper = ((payload[0] << 8) | payload[1]) * 16;
    else if (type === 4) upper = ((payload[0] << 8) | payload[1]) * 65536;
  }
  if (!sawEof) throw new Error('Intel HEX has no end-of-file record (truncated file?).');
  if (chunks.length === 0) throw new Error('Intel HEX has no data.');
  const base = Math.min(...chunks.map((c) => c.addr));
  const end = Math.max(...chunks.map((c) => c.addr + c.bytes.length));
  const data = new Uint8Array(end - base).fill(0xff);
  for (const c of chunks) data.set(c.bytes, c.addr - base);
  return { data, base };
}

function hasPartitionTable(b: Uint8Array): boolean {
  return b.length >= PTABLE_OFFSET + 2 && b[PTABLE_OFFSET] === 0xaa && b[PTABLE_OFFSET + 1] === 0x50;
}

function bootOffset(family: EspFamily): number {
  return family === 'esp32' ? 0x1000 : 0;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function checkAppHeader(app: Uint8Array, family: EspFamily): void {
  if (app[0] !== 0xe9) throw new Error('Not an ESP image: first byte is not 0xE9.');
  const id = app[12] | (app[13] << 8);
  const want = CHIP_ID[family];
  if (id !== want) {
    const found = Object.entries(CHIP_ID).find(([, v]) => v === id)?.[0] ?? `chip id ${id}`;
    throw new Error(`This image was built for ${found}, but the board is ${family}.`);
  }
}

/** Build a bootable image from an app-only binary (S3 only: that is the stock bootloader we carry). */
export function appToMergedImage(app: Uint8Array, family: EspFamily): Uint8Array {
  if (family !== 'esp32-s3') {
    throw new Error(
      `This looks like an app-only image. For ${family} upload a merged flash image ` +
        '(esptool merge_bin, or "idf.py build" then "idf.py merge-bin" with the bootloader at ' +
        `0x${bootOffset(family).toString(16)}).`,
    );
  }
  checkAppHeader(app, family);
  const tpl = b64ToBytes(ESP_S3_BOOT_TEMPLATE_B64);
  const out = new Uint8Array(APP_OFFSET + app.length).fill(0xff);
  out.set(tpl, 0);
  out.set(app, APP_OFFSET);
  return out;
}

/**
 * @param data   file bytes (for .hex: the binary the hex decodes to)
 * @param base   flash address of data[0] (0 for plain .bin files that are merged)
 */
export function classifyEspImage(data: Uint8Array, base: number, family: EspFamily, filename = ''): EspImageResult {
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  if (/bootloader|partition/i.test(filename) && !/merged|flash|full/i.test(filename)) {
    throw new Error(
      'This file looks like a bootloader or partition table piece, not a whole firmware. ' +
        'Upload the merged image or the app .bin.',
    );
  }
  if (base === 0) {
    const bo = bootOffset(family);
    if (data[bo] === 0xe9 && hasPartitionTable(data)) {
      // Merged: confirm it is for this chip before the emulator tries to boot it.
      if (family !== 'esp32') checkAppHeader(data, family);
      return { image: data, kind: 'merged', message: `Merged flash image (${kb(data.length)}), starts at flash offset 0.` };
    }
    if (data[0] === 0xe9) {
      const img = appToMergedImage(data, family);
      return {
        image: img,
        kind: 'app',
        message: `App-only image (${kb(data.length)}): placed at 0x${APP_OFFSET.toString(16)} behind a stock ${family.toUpperCase()} bootloader and the default partition table.`,
      };
    }
    throw new Error('Unrecognised firmware: it is neither a merged flash image nor an ESP app image (no 0xE9 header).');
  }
  if (base === APP_OFFSET && data[0] === 0xe9) {
    const img = appToMergedImage(data, family);
    return {
      image: img,
      kind: 'app',
      message: `App image at 0x${APP_OFFSET.toString(16)} (${kb(data.length)}), added to a stock bootloader and the default partition table.`,
    };
  }
  throw new Error(
    `The firmware starts at flash address 0x${base.toString(16)}. Only a merged image (0x0) or an app at 0x${APP_OFFSET.toString(16)} can be loaded.`,
  );
}

export function espFamilyOf(kind: string): EspFamily | null {
  if (kind === 'esp32' || kind === 'esp32-devkit-c-v4' || kind === 'esp32-cam' || kind === 'wemos-lolin32-lite') return 'esp32';
  if (kind.includes('esp32-s3') || kind === 'xiao-esp32-s3' || kind === 'arduino-nano-esp32') return 'esp32-s3';
  if (kind.includes('c3')) return 'esp32-c3';
  return null;
}

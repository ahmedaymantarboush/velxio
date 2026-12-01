/**
 * Keyless ESP32 web flasher: the real implementation of the `WebFlashImpl`
 * seam (lib/proWebFlash.ts) for Espressif boards, over Web Serial with
 * esptool-js. Nothing here talks to a server or needs a licence.
 *
 * What it does, in order:
 *   1. `preparePort` asks the browser for a serial port (user gesture).
 *   2. `flash` checks the compiled image BEFORE touching the chip: it must
 *      be a merged flash image (bootloader header at the chip's bootloader
 *      offset, partition table at 0x8000) built for the board's chip family.
 *      An app-only .bin written at 0x0 would erase the bootloader, so it is
 *      refused.
 *   3. Resets into the ROM bootloader with the classic DTR/RTS sequence (the
 *      auto-reset circuit of a CH340 / CP210x / FTDI board: DTR -> GPIO0,
 *      RTS -> EN), or the USB-JTAG reset on native USB (PID 0x1001),
 *      syncs at 115200, uploads the stub, switches to a faster baud rate.
 *   4. Checks the chip it found against the board kind.
 *   5. Reads the real flash size and patches it into the image header (like
 *      `esptool write_flash -fs detect`); flash mode and frequency stay as
 *      compiled (qio / dio, 80 MHz / 40 MHz: the build chose them).
 *   6. Writes the image at 0x0 compressed, verifies the MD5 the chip
 *      computes over what it wrote, then hard-resets into the new program.
 *
 * Merged images (arduino-cli `.merged.bin`, the ESP-IDF `merged_flash.bin`)
 * always start at flash offset 0, for every chip: the ESP32 / S2 bootloader
 * sits at 0x1000 inside it, the S3 / C3 one at 0x0.
 */
import {
  NotInBootloaderError,
  type WebFlashImpl,
  type WebFlashProgress,
  type WebFlashRequest,
  type WebFlashResult,
} from './proWebFlash';

export interface EspChipInfo {
  /** Name esptool-js reports for the chip (`loader.chip.CHIP_NAME`). */
  chipName: string;
  /** Extended chip id in the image header (bytes 12-13). */
  imageChipId: number;
  /** Where the second-stage bootloader lives in the flash. */
  bootloaderOffset: number;
}

const ESP32: EspChipInfo = { chipName: 'ESP32', imageChipId: 0x0000, bootloaderOffset: 0x1000 };
const ESP32_S3: EspChipInfo = { chipName: 'ESP32-S3', imageChipId: 0x0009, bootloaderOffset: 0x0000 };
const ESP32_C3: EspChipInfo = { chipName: 'ESP32-C3', imageChipId: 0x0005, bootloaderOffset: 0x0000 };

/**
 * Board kinds this flasher takes. The Arduino Nano ESP32 is left out on
 * purpose: it ships a DFU bootloader and is flashed with dfu-util.
 */
export const ESP_BOARD_CHIPS: Readonly<Record<string, EspChipInfo>> = {
  esp32: ESP32,
  'esp32-devkit-c-v4': ESP32,
  'esp32-cam': ESP32,
  'wemos-lolin32-lite': ESP32,
  'esp32-s3': ESP32_S3,
  'esp32-s3-cam': ESP32_S3,
  'xiao-esp32-s3': ESP32_S3,
  'esp32-c3': ESP32_C3,
  'xiao-esp32-c3': ESP32_C3,
  'aitewinrobot-esp32c3-supermini': ESP32_C3,
};

/** Baud rate after the stub is running. 460800 is safe on CH340 boards. */
export const FLASH_BAUD = 460800;
const ESP_IMAGE_MAGIC = 0xe9;
const PARTITION_TABLE_OFFSET = 0x8000;
const SECTOR = 0x1000;
/** The smallest merged image that can hold bootloader, table and an app. */
const MIN_IMAGE_BYTES = 0x10000;

// ── image checks ────────────────────────────────────────────────────────

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Throws with a user-presentable message when `image` must not be written at 0x0. */
export function validateMergedImage(image: Uint8Array, chip: EspChipInfo, boardLabel = 'this board'): void {
  if (image.length < MIN_IMAGE_BYTES) {
    throw new Error(
      `The build is ${image.length} bytes: too small for a full flash image (bootloader + partition table + app). Compile the project again.`,
    );
  }
  const at = chip.bootloaderOffset;
  if (image[at] !== ESP_IMAGE_MAGIC) {
    throw new Error(
      `The build is not a merged flash image for ${chip.chipName}: no bootloader header at 0x${at.toString(16)}. ` +
        `Writing it at 0x0 would erase the bootloader, so nothing was written.`,
    );
  }
  const id = image[at + 12] | (image[at + 13] << 8);
  if (id !== chip.imageChipId) {
    throw new Error(
      `The build targets another chip (image chip id ${id}); ${boardLabel} is an ${chip.chipName}. Nothing was written.`,
    );
  }
  if (image[PARTITION_TABLE_OFFSET] !== 0xaa || image[PARTITION_TABLE_OFFSET + 1] !== 0x50) {
    throw new Error('The build has no partition table at 0x8000, so it is not a merged flash image. Nothing was written.');
  }
}

/** Drops the 0xFF padding at the end (rounded up to a 4 KB sector). */
export function trimTrailingErased(image: Uint8Array): Uint8Array {
  let end = image.length;
  while (end > 0 && image[end - 1] === 0xff) end--;
  const rounded = Math.min(image.length, Math.max(MIN_IMAGE_BYTES, Math.ceil(end / SECTOR) * SECTOR));
  return rounded === image.length ? image : image.subarray(0, rounded);
}

// ── MD5 (esptool-js only verifies a write when it is given a hash) ─────

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4,
  11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5Hex(data: Uint8Array): string {
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, (data.length << 3) >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(data.length / 2 ** 29), true);
  let a0 = 0x67452301,
    b0 = 0xefcdab89,
    c0 = 0x98badcfe,
    d0 = 0x10325476;
  for (let off = 0; off < padded.length; off += 64) {
    let a = a0,
      b = b0,
      c = c0,
      d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const tmp = d;
      d = c;
      c = b;
      const x = (a + f + MD5_K[i] + dv.getUint32(off + g * 4, true)) | 0;
      b = (b + ((x << MD5_S[i]) | (x >>> (32 - MD5_S[i])))) | 0;
      a = tmp;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => odv.setUint32(i * 4, v >>> 0, true));
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Gives chips that inherit the ESP32's eFuse-based `getChipRevision` (the
 * S3) one that reads their own eFuse fields (esptool.py: major * 100 + minor).
 * The revision only picks a stub variant and a log line; no other chip needs it.
 */
export function fixChipRevision(loader: { chip: EspLoaderLike['chip'] }): void {
  const chip = loader.chip;
  if (chip.CHIP_NAME === 'ESP32-S3' && chip.getMajorChipVersion && chip.getMinorChipVersion) {
    chip.getChipRevision = async (l: unknown) =>
      (await chip.getMajorChipVersion!(l)) * 100 + (await chip.getMinorChipVersion!(l));
  }
}

// ── the flasher ─────────────────────────────────────────────────────────

/** The slice of esptool-js this module uses (lets tests inject a double). */
export interface EsptoolModule {
  ESPLoader: new (opts: Record<string, unknown>) => EspLoaderLike;
  Transport: new (device: unknown, tracing?: boolean, enableSlipReader?: boolean) => TransportLike;
}
export interface TransportLike {
  disconnect(): Promise<void>;
  setDTR(state: boolean): Promise<void>;
  setRTS(state: boolean): Promise<void>;
  getPid?(): number | undefined;
}
export interface EspLoaderLike {
  chip: {
    CHIP_NAME: string;
    getChipRevision?: (loader: unknown) => Promise<number>;
    getMajorChipVersion?: (loader: unknown) => Promise<number>;
    getMinorChipVersion?: (loader: unknown) => Promise<number>;
  };
  detectChip(mode?: string): Promise<void>;
  runStub(): Promise<unknown>;
  changeBaud(): Promise<void>;
  readFlashId(): Promise<number>;
  detectFlashSize(): Promise<string>;
  writeFlash(opts: Record<string, unknown>): Promise<void>;
  eraseFlash(): Promise<unknown>;
}
interface SerialLike {
  requestPort(opts?: unknown): Promise<unknown>;
}

export interface EspWebFlasherDeps {
  /** `navigator.serial`, or a double. Read lazily so SSR / tests can stub it. */
  getSerial?: () => SerialLike | undefined;
  /** Loads esptool-js. Dynamic by default: the chunk loads on first flash. */
  loadEsptool?: () => Promise<EsptoolModule>;
  baud?: number;
}

const defaultGetSerial = (): SerialLike | undefined =>
  typeof navigator !== 'undefined' ? ((navigator as unknown as { serial?: SerialLike }).serial ?? undefined) : undefined;

const defaultLoadEsptool = async (): Promise<EsptoolModule> =>
  (await import('esptool-js')) as unknown as EsptoolModule;

export function createEspWebFlasher(deps: EspWebFlasherDeps = {}): WebFlashImpl {
  const getSerial = deps.getSerial ?? defaultGetSerial;
  const loadEsptool = deps.loadEsptool ?? defaultLoadEsptool;
  const baud = deps.baud ?? FLASH_BAUD;
  /** Port granted at the click by preparePort, used once by the next flash. */
  let granted: unknown = null;

  const chipFor = (kind: string): EspChipInfo => {
    const chip = ESP_BOARD_CHIPS[kind];
    if (!chip) throw new Error(`Flashing ${kind} over Web Serial is not supported.`);
    return chip;
  };

  const requestPort = async (): Promise<unknown> => {
    const serial = getSerial();
    if (!serial) throw new Error('This browser has no Web Serial. Use Chrome or Edge on desktop.');
    try {
      return await serial.requestPort();
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === 'NotFoundError' || name === 'AbortError') {
        throw new Error('No serial port was chosen. Plug the board in with a data USB cable and pick its port.');
      }
      throw err;
    }
  };

  return {
    available(kind: string): boolean {
      return kind in ESP_BOARD_CHIPS && !!getSerial();
    },

    async preparePort(kind: string): Promise<void> {
      chipFor(kind);
      granted = await requestPort();
    },

    async flash(req: WebFlashRequest): Promise<WebFlashResult> {
      const started = Date.now();
      const chip = chipFor(req.boardKind);
      const log = (line: string, phase: WebFlashProgress['phase'] = 'connecting', pct = 0) =>
        req.onProgress({ phase, pct, line });

      // 1. The image first: refuse before the chip is reset or touched.
      const full = base64ToBytes(req.binaryBase64);
      validateMergedImage(full, chip, req.boardKind);
      const image = trimTrailingErased(full);

      // 2. The port.
      const port = granted ?? (await requestPort());
      granted = null;
      if (req.signal.aborted) throw new Error('Cancelled.');

      const esptool = await loadEsptool();
      const transport = new esptool.Transport(port, false);
      let closed = false;
      const close = async () => {
        if (closed) return;
        closed = true;
        try {
          await transport.disconnect();
        } catch {
          /* the port may already be gone (board unplugged) */
        }
      };
      const onAbort = () => void close();
      req.signal.addEventListener('abort', onAbort);

      try {
        const loader = new esptool.ESPLoader({
          transport,
          baudrate: baud,
          terminal: {
            clean() {},
            write: (d: string) => d.trim() && log(d.trim()),
            writeLine: (d: string) => d.trim() && log(d.trim()),
          },
        });

        // 3. Reset into the ROM bootloader, sync, stub, faster baud.
        log('Resetting the board into its bootloader (DTR/RTS)...');
        try {
          // Not loader.main(): esptool-js 0.6.1 / 0.7.1 give the S3 the ESP32's
          // getChipRevision, which reads the ESP32 eFuse address 0x3ff5a00c
          // from an S3 (the S3 ROM faults on it: "Guru Meditation Error ...
          // LoadStoreError", seen against the real S3 ROM in QEMU). main()
          // calls it before the stub, so run its steps here, minus that read.
          await loader.detectChip('default_reset');
          fixChipRevision(loader);
          log(`Chip: ${loader.chip.CHIP_NAME}`);
          if (loader.chip.CHIP_NAME !== chip.chipName) {
            throw new Error(
              `The connected chip is an ${loader.chip.CHIP_NAME}, but this board is an ${chip.chipName}. Nothing was written.`,
            );
          }
          await loader.runStub();
          await loader.changeBaud();
          const flashId = await loader.readFlashId();
          if (flashId === 0xffffff || flashId === 0) {
            throw new Error('Could not talk to the flash chip (flash id ' + flashId.toString(16) + ').');
          }
        } catch (err) {
          if (req.signal.aborted) throw new Error('Cancelled.');
          const msg = err instanceof Error ? err.message : String(err);
          if (/failed to connect|sync|no serial data|invalid head/i.test(msg)) {
            throw new NotInBootloaderError(
              `The board did not answer in bootloader mode (${msg}). Hold BOOT, tap RESET (EN), release BOOT, then try again. ` +
                `Check the USB cable carries data and that no other app (Arduino IDE, a serial monitor) has the port open.`,
            );
          }
          throw err;
        }

        // 4. The chip we found must be the board we are flashing.
        const found = loader.chip.CHIP_NAME;
        if (found !== chip.chipName) {
          throw new Error(
            `The connected chip is an ${found}, but this board is an ${chip.chipName}. Nothing was written.`,
          );
        }
        log(`Connected: ${found}`);

        // 5. Real flash size into the header; mode and frequency as built.
        let flashSize = 'keep';
        try {
          const detected = await loader.detectFlashSize();
          if (/^\d+MB$/.test(detected)) flashSize = detected;
          log(`Flash size: ${detected}`);
        } catch {
          log('Flash size not detected; keeping the size in the image.');
        }
        if (flashSize !== 'keep' && image.length > parseInt(flashSize, 10) * 1024 * 1024) {
          throw new Error(`The image (${image.length} bytes) does not fit in the ${flashSize} flash. Nothing was written.`);
        }

        // 6. Write + verify.
        if (req.eraseAll) {
          req.onProgress({ phase: 'erasing', pct: 0, line: 'Erasing the whole flash chip...' });
          await loader.eraseFlash();
        }
        req.onProgress({ phase: 'writing', pct: 0, line: `Writing ${image.length} bytes at 0x0...` });
        await loader.writeFlash({
          fileArray: [{ data: image, address: 0 }],
          flashMode: 'keep',
          flashFreq: 'keep',
          flashSize,
          eraseAll: false,
          compress: true,
          reportProgress: (_i: number, written: number, total: number) =>
            req.onProgress({ phase: 'writing', pct: total ? Math.round((100 * written) / total) : 0 }),
          calculateMD5Hash: (img: Uint8Array) => md5Hex(img),
        });
        req.onProgress({ phase: 'writing', pct: 100, line: 'Write verified (MD5 matches).' });

        // 7. Run the new program.
        req.onProgress({ phase: 'resetting', pct: 100, line: 'Resetting the board...' });
        // esptool-js 0.6.1's own `after('hard_reset')` only releases RTS: it
        // never pulls EN low first, so the chip would stay in the bootloader.
        // Pulse EN ourselves with DTR low (GPIO0 high): the chip boots the app.
        await transport.setDTR(false);
        await transport.setRTS(true);
        await new Promise((r) => setTimeout(r, 100));
        await transport.setRTS(false);
        return { chipName: found, elapsedMs: Date.now() - started };
      } finally {
        req.signal.removeEventListener('abort', onAbort);
        await close();
      }
    },

    bootloaderHint() {
      return null;
    },
  };
}

/** Installs the flasher unless an overlay already brought its own. */
export async function installEspWebFlasher(): Promise<void> {
  const { getWebFlashImpl, installWebFlashImpl } = await import('./proWebFlash');
  if (getWebFlashImpl()) return;
  installWebFlashImpl(createEspWebFlasher());
}

/**
 * Metadata the UI shows for an uploaded ready-made firmware: image kind
 * (merged vs app) and the offsets table. Synthetic images, no fixtures.
 * Plus the store contract: an upload marks the board, any code compile
 * (and "Back to code") clears the mark.
 */
import { describe, it, expect } from 'vitest';
import { readFirmwareFile, binaryToIntelHex } from '../utils/firmwareLoader';
import { useSimulatorStore } from '../store/useSimulatorStore';
import type { UploadedFirmwareInfo } from '../types/firmware';

const fileOf = (name: string, bytes: Uint8Array | string) => new File([bytes as BlobPart], name);

/** Minimal valid ESP32-S3 app image header (0xE9 magic, chip id 9). */
const s3App = (size = 0x4000) => {
  const b = new Uint8Array(size);
  b[0] = 0xe9;
  b[12] = 9; // CHIP_ID esp32-s3
  return b;
};

/** Minimal ELF32-LE file with one PT_LOAD segment. */
function elfWithSegment(paddr: number, payload: Uint8Array, machine = 0x28): Uint8Array {
  const HEADER = 52;
  const PHENT = 32;
  const DATA_OFF = 0x100;
  const out = new Uint8Array(DATA_OFF + payload.length);
  const v = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0], 0); // magic, 32-bit, LE, version
  v.setUint16(18, machine, true); // e_machine
  v.setUint32(28, HEADER, true); // e_phoff
  v.setUint16(42, PHENT, true); // e_phentsize
  v.setUint16(44, 1, true); // e_phnum
  const ph = HEADER;
  v.setUint32(ph + 0, 1, true); // PT_LOAD
  v.setUint32(ph + 4, DATA_OFF, true); // p_offset
  v.setUint32(ph + 12, paddr, true); // p_paddr
  v.setUint32(ph + 16, payload.length, true); // p_filesz
  out.set(payload, DATA_OFF);
  return out;
}

describe('firmware upload metadata (offsets for the UI)', () => {
  it('ESP32-S3 app-only .bin: kind=app, stock bootloader + partition table + app at 0x10000', async () => {
    const app = s3App(0x4000);
    const r = await readFirmwareFile(fileOf('blink.bin', app), 'esp32-s3');
    expect(r.imageKind).toBe('app');
    expect(r.segments).toEqual([
      { label: 'Bootloader', offset: 0x0 },
      { label: 'Partition table', offset: 0x8000 },
      { label: 'App', offset: 0x10000, size: 0x4000 },
    ]);
  });

  it('ESP32-S3 merged image: kind=merged, app size = image past 0x10000', async () => {
    const img = new Uint8Array(0x10000 + 0x2000);
    img[0] = 0xe9; // bootloader image magic at boot offset 0 (S3)
    img[12] = 9; // chip id in the bootloader header
    img[0x8000] = 0xaa; // partition table magic
    img[0x8001] = 0x50;
    const r = await readFirmwareFile(fileOf('full.flash.bin', img), 'esp32-s3-cam');
    expect(r.imageKind).toBe('merged');
    expect(r.segments?.[2]).toEqual({ label: 'App', offset: 0x10000, size: 0x2000 });
  });

  it('Intel HEX of an app at 0x10000 reports the same layout', async () => {
    const hex = binaryToIntelHex(s3App(0x1000), 0x10000);
    const r = await readFirmwareFile(fileOf('app.hex', hex), 'esp32-s3');
    expect(r.imageKind).toBe('app');
    expect(r.segments?.[2]).toEqual({ label: 'App', offset: 0x10000, size: 0x1000 });
  });

  it('RP2040 .bin: single firmware segment at 0', async () => {
    const r = await readFirmwareFile(
      fileOf('fw.bin', new Uint8Array(5000)),
      'raspberry-pi-pico',
    );
    expect(r.imageKind).toBeUndefined();
    expect(r.segments).toEqual([{ label: 'Firmware', offset: 0, size: 5000 }]);
  });

  it('AVR Intel HEX: one program segment with its decoded size', async () => {
    const hex = binaryToIntelHex(new Uint8Array(120).fill(0x11));
    const r = await readFirmwareFile(fileOf('sketch.hex', hex), 'arduino-uno');
    expect(r.segments).toEqual([{ label: 'Program', offset: 0, size: 120 }]);
  });

  it('ELF: one row per PT_LOAD segment with its physical address', async () => {
    const elf = elfWithSegment(0x08000000, new Uint8Array(64).fill(0x5a));
    const r = await readFirmwareFile(fileOf('fw.elf', elf), 'raspberry-pi-pico');
    expect(r.segments).toEqual([{ label: 'Program', offset: 0x08000000, size: 64 }]);
  });
});

describe('uploaded-firmware state on the board', () => {
  const info: UploadedFirmwareInfo = {
    fileName: 'blink.bin',
    fileSize: 16384,
    format: 'bin',
    imageKind: 'app',
    segments: [{ label: 'App', offset: 0x10000, size: 16384 }],
    uploadedAt: Date.now(),
  };

  const board = {
    id: 'b-fw',
    boardKind: 'esp32-s3',
    name: undefined,
    languageMode: 'arduino',
    activeFileGroupId: 'g-fw',
    boardOptions: undefined,
    libraries: undefined,
    spiffsFiles: undefined,
    compiledProgram: null,
  } as never;

  it('an upload marks the board; a code compile clears the mark; clearUploadedFirmware clears it', () => {
    const sim = useSimulatorStore.getState();
    useSimulatorStore.setState({ boards: [board], activeBoardId: 'b-fw' } as never);

    sim.compileBoardProgram('b-fw', 'AAAA', { uploadedFirmware: info });
    expect(useSimulatorStore.getState().boards[0].uploadedFirmware?.fileName).toBe('blink.bin');

    // A compile from editor sources passes no uploadedFirmware: back to code.
    useSimulatorStore.getState().compileBoardProgram('b-fw', 'BBBB');
    expect(useSimulatorStore.getState().boards[0].uploadedFirmware).toBeUndefined();

    // Upload again, then "Back to code".
    useSimulatorStore.getState().compileBoardProgram('b-fw', 'AAAA', { uploadedFirmware: info });
    expect(useSimulatorStore.getState().boards[0].uploadedFirmware?.fileName).toBe('blink.bin');
    useSimulatorStore.getState().clearUploadedFirmware('b-fw');
    expect(useSimulatorStore.getState().boards[0].uploadedFirmware).toBeUndefined();
  });
});

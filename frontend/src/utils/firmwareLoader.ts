/**
 * Firmware file loader — reads .hex, .bin, and .elf files and converts them
 * into the string format expected by compileBoardProgram().
 *
 * - AVR boards expect Intel HEX text
 * - RP2040 boards expect base64-encoded raw binary
 * - ESP32 boards expect base64-encoded binary (merged flash image or raw app)
 */

import type { BoardKind } from '../types/board';
import type { FirmwareSegment } from '../types/firmware';

// ── Format detection ─────────────────────────────────────────────────────────

export type FirmwareFormat = 'hex' | 'bin' | 'elf';

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46]; // \x7FELF

export function detectFirmwareFormat(filename: string, bytes: Uint8Array): FirmwareFormat {
  // Check ELF magic
  if (
    bytes.length >= 4 &&
    bytes[0] === ELF_MAGIC[0] &&
    bytes[1] === ELF_MAGIC[1] &&
    bytes[2] === ELF_MAGIC[2] &&
    bytes[3] === ELF_MAGIC[3]
  ) {
    return 'elf';
  }

  // Check file extension
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (ext === 'hex' || ext === 'ihex') return 'hex';
  if (ext === 'elf') return 'elf';

  // Check if content looks like Intel HEX (first non-empty line starts with ':')
  const firstByte = bytes[0];
  if (firstByte === 0x3a) return 'hex'; // ':' character

  return 'bin';
}

// ── ELF architecture detection ───────────────────────────────────────────────

// ELF e_machine values
const EM_ARM = 0x28;
const EM_AVR = 0x53;
const EM_XTENSA = 0x5e;
const EM_RISCV = 0xf3;

export interface ElfInfo {
  machine: number;
  is32bit: boolean;
  isLittleEndian: boolean;
  suggestedBoard: BoardKind | null;
  architectureName: string;
}

export function detectArchitectureFromElf(bytes: Uint8Array): ElfInfo | null {
  if (bytes.length < 20) return null;
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return null;

  const is32bit = bytes[4] === 1;
  const isLittleEndian = bytes[5] === 1;

  // e_machine at offset 18 (2 bytes)
  const machine = isLittleEndian ? bytes[18] | (bytes[19] << 8) : (bytes[18] << 8) | bytes[19];

  let suggestedBoard: BoardKind | null = null;
  let architectureName = 'Unknown';

  switch (machine) {
    case EM_AVR:
      suggestedBoard = 'arduino-uno';
      architectureName = 'AVR';
      break;
    case EM_ARM:
      suggestedBoard = 'raspberry-pi-pico';
      architectureName = 'ARM';
      break;
    case EM_RISCV:
      suggestedBoard = 'esp32-c3';
      architectureName = 'RISC-V';
      break;
    case EM_XTENSA:
      suggestedBoard = 'esp32';
      architectureName = 'Xtensa';
      break;
  }

  return { machine, is32bit, isLittleEndian, suggestedBoard, architectureName };
}

// ── ELF program extraction ───────────────────────────────────────────────────

/**
 * Extract loadable (PT_LOAD) segments from a 32-bit ELF file.
 * Returns a flat binary image starting at the lowest physical address.
 */
export interface ElfExtractResult {
  /** Flat binary image starting at the lowest physical address. */
  flat: Uint8Array;
  /** The PT_LOAD segments the flat image was built from. */
  segments: { paddr: number; size: number }[];
}

export function extractLoadSegmentsFromElfDetailed(bytes: Uint8Array): ElfExtractResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const is32bit = bytes[4] === 1;
  const isLE = bytes[5] === 1;

  if (!is32bit) {
    throw new Error('Only 32-bit ELF files are supported');
  }

  const u16 = (off: number) => (isLE ? view.getUint16(off, true) : view.getUint16(off, false));
  const u32 = (off: number) => (isLE ? view.getUint32(off, true) : view.getUint32(off, false));

  // ELF32 header fields
  const e_phoff = u32(28); // program header table offset
  const e_phentsize = u16(42); // program header entry size
  const e_phnum = u16(44); // number of program header entries

  if (e_phoff === 0 || e_phnum === 0) {
    throw new Error('ELF file has no program headers');
  }

  // Collect PT_LOAD segments
  const PT_LOAD = 1;
  const segments: { paddr: number; data: Uint8Array }[] = [];

  for (let i = 0; i < e_phnum; i++) {
    const phOff = e_phoff + i * e_phentsize;
    if (phOff + e_phentsize > bytes.length) break;

    const p_type = u32(phOff);
    if (p_type !== PT_LOAD) continue;

    const p_offset = u32(phOff + 4);
    const p_paddr = u32(phOff + 12);
    const p_filesz = u32(phOff + 16);

    if (p_filesz === 0) continue;
    if (p_offset + p_filesz > bytes.length) {
      throw new Error(`ELF segment at offset 0x${p_offset.toString(16)} extends beyond file`);
    }

    segments.push({
      paddr: p_paddr,
      data: bytes.slice(p_offset, p_offset + p_filesz),
    });
  }

  if (segments.length === 0) {
    throw new Error('No loadable segments found in ELF file');
  }

  // Sort by physical address and create flat binary
  segments.sort((a, b) => a.paddr - b.paddr);
  const baseAddr = segments[0].paddr;
  const lastSeg = segments[segments.length - 1];
  const totalSize = lastSeg.paddr - baseAddr + lastSeg.data.length;
  const result = new Uint8Array(totalSize);

  for (const seg of segments) {
    result.set(seg.data, seg.paddr - baseAddr);
  }

  return {
    flat: result,
    segments: segments.map((s) => ({ paddr: s.paddr, size: s.data.length })),
  };
}

export function extractLoadSegmentsFromElf(bytes: Uint8Array): Uint8Array {
  return extractLoadSegmentsFromElfDetailed(bytes).flat;
}

// ── Binary ↔ Intel HEX conversion ───────────────────────────────────────────

/** Convert a flat binary to Intel HEX text format (16 bytes per data record). */
export function binaryToIntelHex(data: Uint8Array, baseAddress = 0): string {
  const lines: string[] = [];
  let upper = 0;
  const BYTES_PER_LINE = 16;

  for (let off = 0; off < data.length; off += BYTES_PER_LINE) {
    const count = Math.min(BYTES_PER_LINE, data.length - off);
    const full = baseAddress + off;
    // Past 64 KB the 16-bit address wraps: an extended linear address record
    // (type 04) carries the upper half.
    if (full >>> 16 !== upper || (off === 0 && full >>> 16 !== 0)) {
      upper = full >>> 16;
      const hi = [0x02, 0x00, 0x00, 0x04, (upper >> 8) & 0xff, upper & 0xff];
      const sum = hi.reduce((a, b) => a + b, 0);
      lines.push(':' + hi.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase() + ((~sum + 1) & 0xff).toString(16).padStart(2, '0').toUpperCase());
    }
    const addr = full & 0xffff;
    let line = ':';

    // Byte count
    line += count.toString(16).padStart(2, '0').toUpperCase();
    // Address (16-bit)
    line += (addr & 0xffff).toString(16).padStart(4, '0').toUpperCase();
    // Record type 0x00 = data
    line += '00';

    let checksum = count + ((addr >> 8) & 0xff) + (addr & 0xff) + 0x00;
    for (let i = 0; i < count; i++) {
      const b = data[off + i];
      line += b.toString(16).padStart(2, '0').toUpperCase();
      checksum += b;
    }

    // Two's complement checksum
    line += ((~checksum + 1) & 0xff).toString(16).padStart(2, '0').toUpperCase();
    lines.push(line);
  }

  // EOF record
  lines.push(':00000001FF');
  return lines.join('\n');
}

/** Convert ArrayBuffer to base64 string. */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// ── Board classification helpers ─────────────────────────────────────────────

import {
  classifyEspImage,
  espFamilyOf,
  intelHexToBinary,
  mergeFirmwareParts,
  guessOffsetForName,
  parseFlasherArgs,
  type FirmwarePart,
} from './espFirmwareImage';
import { elfFunctionSymbols, elfObjectSymbols, type ElfFunction } from './elfSymbols';

const AVR_BOARDS = new Set<BoardKind>(['arduino-uno', 'arduino-nano', 'arduino-mega', 'attiny85']);

function isAvrBoard(kind: BoardKind): boolean {
  return AVR_BOARDS.has(kind);
}

// ── Main entry point ─────────────────────────────────────────────────────────

export interface FirmwareLoadResult {
  /** Program string ready for compileBoardProgram() */
  program: string;
  /** Detected format */
  format: FirmwareFormat;
  /** ELF info if available */
  elfInfo: ElfInfo | null;
  /** Human-readable status */
  message: string;
  /** ESP images: whether the upload was a full flash image or an app-only image. */
  imageKind?: 'merged' | 'app';
  /** Image layout as offsets, for the UI's firmware details card. */
  segments?: FirmwareSegment[];
}

/** Standard ESP flash layout labels (offsets the ESP-IDF build fixes). */
function espSegments(family: 'esp32' | 'esp32-s3', appSize: number): FirmwareSegment[] {
  // Classic ESP32 boots from 0x1000, S2/S3/C3 from 0x0.
  const bootAt = family === 'esp32' ? 0x1000 : 0x0;
  return [
    { label: 'Bootloader', offset: bootAt },
    { label: 'Partition table', offset: 0x8000 },
    { label: 'App', offset: 0x10000, size: appSize },
  ];
}

const MAX_FILE_SIZE = 16 * 1024 * 1024; // 16 MB absolute max

/**
 * Read a firmware file and convert it to the format expected by compileBoardProgram().
 *
 * @param file - The File object from the file input
 * @param boardKind - The current board's kind (determines output format)
 * @returns The program string + metadata
 */
export async function readFirmwareFile(
  file: File,
  boardKind: BoardKind,
): Promise<FirmwareLoadResult> {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max ${MAX_FILE_SIZE / 1024 / 1024} MB.`,
    );
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const format = detectFirmwareFormat(file.name, bytes);

  let elfInfo: ElfInfo | null = null;
  let program: string;
  let message: string;
  let segments: FirmwareSegment[] | undefined;

  // ESP32 family: the emulator boots a flash image that starts at offset 0.
  const esp = espFamilyOf(boardKind) === 'esp32-s3' ? 'esp32-s3' : null; // other ESP boards keep their existing paths
  if (esp && format === 'hex') {
    const { data, base } = intelHexToBinary(new TextDecoder().decode(bytes));
    if (esp === 'esp32-s3') {
      const r = classifyEspImage(data, base, esp, file.name);
      const appSize = r.kind === 'app' ? data.length : Math.max(0, r.image.length - 0x10000);
      return {
        program: arrayBufferToBase64(r.image.buffer as ArrayBuffer),
        format,
        elfInfo: null,
        message: `Loaded Intel HEX: ${r.message}`,
        imageKind: r.kind,
        segments: espSegments(esp, appSize),
      };
    }
    return {
      program: arrayBufferToBase64(data.buffer as ArrayBuffer),
      format,
      elfInfo: null,
      message: `Loaded Intel HEX firmware (${(data.length / 1024).toFixed(1)} KB, base 0x${base.toString(16)})`,
    };
  }
  if (esp === 'esp32-s3' && format === 'bin') {
    const r = classifyEspImage(bytes, 0, esp, file.name);
    const appSize = r.kind === 'app' ? bytes.length : Math.max(0, r.image.length - 0x10000);
    return {
      program: arrayBufferToBase64(r.image.buffer as ArrayBuffer),
      format,
      elfInfo: null,
      message: `Loaded binary firmware: ${r.message}`,
      imageKind: r.kind,
      segments: espSegments(esp, appSize),
    };
  }
  if (esp && format === 'elf') {
    throw new Error(
      'An ELF file is not bootable on an ESP32 (it needs the bootloader and a flash image). ' +
        'Upload the .bin that "idf.py build" writes, or a merged image.',
    );
  }

  switch (format) {
    case 'hex': {
      // Intel HEX — read as text
      const text = new TextDecoder().decode(bytes);
      if (isAvrBoard(boardKind)) {
        // AVR/RISC-V: pass HEX text directly
        program = text;
      } else {
        // Non-AVR boards: we could parse HEX → binary → base64, but loadHex also exists
        // for ESP32-C3 and RISC-V. Pass as text and let compileBoardProgram route it.
        program = text;
      }
      message = `Loaded Intel HEX firmware (${(file.size / 1024).toFixed(1)} KB)`;
      // Offsets for the details card, best effort: a corrupt file fails on
      // load downstream, so only report what parsed cleanly here.
      try {
        const { data, base } = intelHexToBinary(text);
        segments = [{ label: 'Program', offset: base, size: data.length }];
      } catch {
        segments = undefined;
      }
      break;
    }

    case 'bin': {
      // Raw binary — convert to base64
      program = arrayBufferToBase64(buffer);
      message = `Loaded binary firmware (${(file.size / 1024).toFixed(1)} KB)`;
      segments = [{ label: 'Firmware', offset: 0, size: bytes.length }];
      break;
    }

    case 'elf': {
      elfInfo = detectArchitectureFromElf(bytes);
      const archName = elfInfo?.architectureName ?? 'unknown';

      // Extract loadable segments
      const extracted = extractLoadSegmentsFromElfDetailed(bytes);
      const loadData = extracted.flat;
      segments = extracted.segments.map((s, i) => ({
        label: extracted.segments.length === 1 ? 'Program' : `Segment ${i + 1}`,
        offset: s.paddr,
        size: s.size,
      }));

      if (isAvrBoard(boardKind)) {
        // AVR needs Intel HEX text
        program = binaryToIntelHex(loadData);
        message = `Loaded ELF firmware (${archName}, ${(file.size / 1024).toFixed(1)} KB) → Intel HEX`;
      } else {
        // RP2040/ESP32 need base64 binary
        program = arrayBufferToBase64(loadData.buffer as ArrayBuffer);
        message = `Loaded ELF firmware (${archName}, ${(file.size / 1024).toFixed(1)} KB) → binary`;
      }
      break;
    }
  }

  return { program, format, elfInfo, message, segments };
}

// ── Multi-file ESP-IDF upload ────────────────────────────────────────────────

export interface FirmwarePartPlacement {
  name: string;
  offset: number;
  size: number;
}

export interface FirmwarePartsResult extends FirmwareLoadResult {
  /** One line per merged part ("bootloader.bin → 0x0 (24.0 KB)"). */
  lines: string[];
  /** Where each merged part landed, for the UI's firmware details card. */
  parts: FirmwarePartPlacement[];
  /** Size of the merged flash image in bytes (offset 0 to the end of the last
   *  part, gaps included): the figure the notice reports, and the one the
   *  details card must show too, not the sum of the parts. */
  imageSize: number;
  /** Function symbols, when one of the files was the build's .elf. */
  symbols: ElfFunction[];
  /** Variables of the same .elf (watch by name). */
  dataSymbols: ElfFunction[];
}

/**
 * Preview how a picked set of ESP-IDF build files would be placed, without
 * merging: one row per file with its role and resolved offset, for the
 * multi-file upload UI's editable list. Same resolution order as
 * readFirmwareParts (flasher_args.json in the set, then name guess); rows
 * with offset null need the user to type one.
 */
export interface FirmwarePartPlanEntry {
  name: string;
  size: number;
  /** bin = flashable, flasher_args = offset source, elf = debug symbols,
      hex = refused, other = unsupported. */
  role: 'bin' | 'flasher_args' | 'elf' | 'hex' | 'other';
  offset: number | null;
  offsetSource: 'flasher_args' | 'guess' | null;
  /** elf rows: how many function symbols it yields. */
  symbolCount?: number;
}

export async function planFirmwareParts(
  files: File[],
  boardKind: BoardKind,
): Promise<FirmwarePartPlanEntry[]> {
  const family = espFamilyOf(boardKind);
  if (!family) {
    throw new Error('Multi-file firmware upload is for ESP32-family boards.');
  }
  const argOffsets = new Map<string, number>();
  const bins: { file: File; bytes: Uint8Array }[] = [];
  const plan: FirmwarePartPlanEntry[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = detectFirmwareFormat(file.name, bytes);
    if (file.name.toLowerCase().endsWith('.json')) {
      const entries = parseFlasherArgs(new TextDecoder().decode(bytes));
      if (!entries) {
        plan.push({ name: file.name, size: file.size, role: 'other', offset: null, offsetSource: null });
        continue;
      }
      for (const e of entries) argOffsets.set(e.name, e.offset);
      plan.push({ name: file.name, size: file.size, role: 'flasher_args', offset: null, offsetSource: null });
      continue;
    }
    if (format === 'elf') {
      plan.push({
        name: file.name,
        size: file.size,
        role: 'elf',
        offset: null,
        offsetSource: null,
        symbolCount: elfFunctionSymbols(bytes).length,
      });
      continue;
    }
    if (format === 'hex') {
      plan.push({ name: file.name, size: file.size, role: 'hex', offset: null, offsetSource: null });
      continue;
    }
    bins.push({ file, bytes });
    plan.push({ name: file.name, size: file.size, role: 'bin', offset: null, offsetSource: null });
  }
  for (const entry of plan) {
    if (entry.role !== 'bin') continue;
    const fromArgs = argOffsets.get(entry.name);
    if (fromArgs != null) {
      entry.offset = fromArgs;
      entry.offsetSource = 'flasher_args';
    } else {
      const guessed = guessOffsetForName(entry.name, family);
      entry.offset = guessed;
      entry.offsetSource = guessed != null ? 'guess' : null;
    }
  }
  return plan;
}

/**
 * Read an ESP-IDF build directory's output set (bootloader, partition table,
 * app, optional ota_data / filesystem / flasher_args.json / the build's .elf)
 * and merge it into one flash image for compileBoardProgram().
 *
 * Offset resolution per file, first hit wins: the UI's `offsets` override,
 * then a flasher_args.json among the files (exact, from the build), then the
 * name-based guess. An .elf in the set is not flashed — it yields the debug
 * panel's symbols. Intel HEX parts are refused: a hex carries its own base,
 * which conflicts with the per-file offsets this flow is built on.
 */
export async function readFirmwareParts(
  files: File[],
  boardKind: BoardKind,
  offsets: Record<string, number> = {},
): Promise<FirmwarePartsResult> {
  const family = espFamilyOf(boardKind);
  if (!family) {
    throw new Error('Multi-file firmware upload is for ESP32-family boards.');
  }

  const argOffsets = new Map<string, number>();
  const flashables: FirmwarePart[] = [];
  let symbols: ElfFunction[] = [];
  let dataSymbols: ElfFunction[] = [];
  const missing: string[] = [];

  // Two passes: a flasher_args.json anywhere in the set places every part,
  // so offsets are resolved only after all json/elf files are consumed.
  const bins: { file: File; bytes: Uint8Array }[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = detectFirmwareFormat(file.name, bytes);
    if (file.name.toLowerCase().endsWith('.json')) {
      for (const e of parseFlasherArgs(new TextDecoder().decode(bytes)) ?? []) {
        argOffsets.set(e.name, e.offset);
      }
      continue;
    }
    if (format === 'elf') {
      symbols = elfFunctionSymbols(bytes);
      dataSymbols = elfObjectSymbols(bytes);
      continue;
    }
    if (format === 'hex') {
      throw new Error(
        `${file.name}: Intel HEX files carry their own addresses and cannot be ` +
          'merged as parts. Upload the .bin files from the build instead.',
      );
    }
    bins.push({ file, bytes });
  }

  for (const { file, bytes } of bins) {
    const offset = offsets[file.name] ?? argOffsets.get(file.name) ?? guessOffsetForName(file.name, family);
    if (offset == null) {
      missing.push(file.name);
      continue;
    }
    flashables.push({ name: file.name, data: bytes, offset });
  }

  if (missing.length) {
    throw new Error(
      `No flash offset known for: ${missing.join(', ')}. Type the offset, or add the ` +
        'flasher_args.json from the idf.py build directory.',
    );
  }
  const merged = mergeFirmwareParts(flashables, family);
  return {
    program: arrayBufferToBase64(merged.image.buffer as ArrayBuffer),
    format: 'bin',
    elfInfo: null,
    message: merged.message,
    lines: merged.lines,
    imageSize: merged.image.length,
    parts: flashables
      .map((p) => ({ name: p.name, offset: p.offset, size: p.data.length }))
      .sort((a, b) => a.offset - b.offset),
    symbols,
    dataSymbols,
  };
}

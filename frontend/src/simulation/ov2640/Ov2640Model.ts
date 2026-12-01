/**
 * OV2640 SCCB register model (OmniVision OV2640 Color CMOS UXGA camera chip,
 * Advanced Information Preliminary Datasheet, "Device Control Register List",
 * Tables 12 and 13).
 *
 * What is modelled, all from the datasheet:
 *   - SCCB slave ID 0x60 write / 0x61 read, i.e. 7-bit address 0x30.
 *   - Two register banks selected by register 0xFF bit 0 (0 = DSP bank,
 *     Table 12; 1 = sensor bank, Table 13). 0xFF itself reads back in both.
 *   - Power-on defaults of every register the datasheet lists a default for.
 *   - Read-only identity: PIDH 0x26, PIDL (0x41 in the datasheet's register
 *     list, 0x42 on shipping modules, selectable), MIDH 0x7F, MIDL 0xA2.
 *   - COM7 SRST (bit 7): writing 1 returns every register to its default
 *     and the bit reads back 0.
 *   - Derived settings a driver programs: output size (ZMOW/ZMOH/ZMHH, units
 *     of 4 pixels), DVP output format (IMAGE_MODE 0xDA), colour bar (COM7[1]),
 *     software standby (COM2[4]).
 *   - Hardware reset (RESETB low): all registers to defaults.
 *
 * What is NOT modelled, on purpose: the pixel pipeline (exposure, AGC, DSP
 * filters), the DVP timing, and the 12 KB DSP microcontroller memory. The
 * model holds the frame a host injected; it does not re-encode it.
 *
 * SCCB transactions: a write is [register, value]; a read is a write of
 * [register] followed by a read phase (the bus has a STOP between them on
 * real SCCB, an I2C master may use a repeated START). The register pointer
 * does not auto-increment: SCCB is a single-register protocol, so reading
 * several bytes returns the same register.
 */
import type { I2CDevice } from '../I2CBusManager';

export const OV2640_ADDRESS = 0x30;

export const BANK_SEL = 0xff;
export const BANK_DSP = 0;
export const BANK_SENSOR = 1;

// Sensor bank (Table 13)
export const REG_COM2 = 0x09;
export const REG_PIDH = 0x0a;
export const REG_PIDL = 0x0b;
export const REG_COM7 = 0x12;
export const REG_MIDH = 0x1c;
export const REG_MIDL = 0x1d;
// DSP bank (Table 12)
export const REG_R_BYPASS = 0x05;
export const REG_ZMOW = 0x5a;
export const REG_ZMOH = 0x5b;
export const REG_ZMHH = 0x5c;
export const REG_IMAGE_MODE = 0xda;

export const PID_HIGH = 0x26;
export const MID_HIGH = 0x7f;
export const MID_LOW = 0xa2;

export type Ov2640Format = 'yuv422' | 'raw10' | 'rgb565' | 'jpeg';

/** Defaults of Table 12 (DSP bank, BANK_SEL = 0). Unlisted registers read 0. */
const DSP_DEFAULTS: Record<number, number> = {
  0x05: 0x01, 0x44: 0x0c, 0x50: 0x00, 0x51: 0x40, 0x52: 0xf0, 0x53: 0x00,
  0x54: 0x00, 0x55: 0x08, 0x56: 0x00, 0x57: 0x00, 0x5a: 0x58, 0x5b: 0x48,
  0x5c: 0x00, 0x7c: 0x00, 0x7d: 0x00, 0x86: 0x0d, 0x87: 0x50, 0x8c: 0x00,
  0xc0: 0x80, 0xc1: 0x60, 0xc2: 0x0c, 0xc3: 0xff, 0xd3: 0x82, 0xda: 0x00,
  0xe0: 0x04, 0xf0: 0x04, 0xf8: 0x01, 0xfc: 0x80, 0xfd: 0x00, 0xfe: 0x00,
};

/**
 * Defaults of Table 13 (sensor bank, BANK_SEL = 1). Registers whose default
 * the datasheet gives per resolution (COM1, HREFEND, VSTRT, REG32) take the
 * UXGA value, the mode of COM7 = 0x00.
 */
const SENSOR_DEFAULTS: Record<number, number> = {
  0x00: 0x00, 0x03: 0x0f, 0x04: 0x20, 0x08: 0x40, 0x09: 0x00,
  0x0c: 0x38, 0x0d: 0x07, 0x10: 0x33, 0x11: 0x00, 0x12: 0x00, 0x13: 0xc7,
  0x14: 0x50, 0x15: 0x00, 0x17: 0x11, 0x18: 0x75, 0x19: 0x01, 0x1a: 0x97,
  0x24: 0x78, 0x25: 0x68, 0x26: 0xd4, 0x2a: 0x00, 0x2b: 0x00, 0x2d: 0x00,
  0x2e: 0x00, 0x2f: 0x00, 0x30: 0x08, 0x31: 0x30, 0x32: 0x36, 0x34: 0x20,
  0x45: 0x00, 0x46: 0x00, 0x47: 0x00, 0x48: 0x00, 0x49: 0x00, 0x4b: 0x20,
  0x4e: 0x00, 0x4f: 0xca, 0x50: 0xa8, 0x5d: 0x00, 0x5e: 0x00, 0x5f: 0x00,
  0x60: 0x00, 0x61: 0x80, 0x62: 0x90,
};

const SENSOR_READ_ONLY = new Set([REG_PIDH, REG_PIDL, REG_MIDH, REG_MIDL]);

export interface Ov2640Frame {
  /** The bytes the host injected (a JPEG from the webcam). */
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Ov2640Options {
  /** PIDL: 0x42 is what shipping modules report, 0x41 the datasheet list. */
  pidLow?: number;
  /** Address override. The part has one fixed ID, 0x60/0x61. */
  address?: number;
}

export class Ov2640 implements I2CDevice {
  public address: number;
  private readonly pidLow: number;
  private readonly dsp = new Uint8Array(256);
  private readonly sensor = new Uint8Array(256);
  private bankSel = 0x7f;
  private pointer = 0;
  /** The next written byte of this phase is the register pointer. */
  private expectPointer = true;
  private latest: Ov2640Frame | null = null;

  /** Called after a write, with the bank it hit, the register and the value. */
  onRegisterWrite: ((bank: number, reg: number, value: number) => void) | null = null;
  /** Called when the chip returns to its defaults (SRST or RESETB). */
  onReset: (() => void) | null = null;

  constructor(opts: Ov2640Options = {}) {
    this.address = (opts.address ?? OV2640_ADDRESS) & 0x7f;
    this.pidLow = (opts.pidLow ?? 0x42) & 0xff;
    this.resetRegisters();
  }

  // ── Register file ───────────────────────────────────────────────────────

  private resetRegisters(): void {
    this.dsp.fill(0);
    this.sensor.fill(0);
    for (const [r, v] of Object.entries(DSP_DEFAULTS)) this.dsp[+r] = v;
    for (const [r, v] of Object.entries(SENSOR_DEFAULTS)) this.sensor[+r] = v;
    this.sensor[REG_PIDH] = PID_HIGH;
    this.sensor[REG_PIDL] = this.pidLow;
    this.sensor[REG_MIDH] = MID_HIGH;
    this.sensor[REG_MIDL] = MID_LOW;
    this.bankSel = 0x7f; // RA_DLMT default, bank 1 (sensor)
  }

  /** RESETB pulled low: a complete hardware reset. */
  hardwareReset(): void {
    this.resetRegisters();
    this.expectPointer = true;
    this.onReset?.();
  }

  get bank(): number {
    return this.bankSel & 1;
  }

  /** Register `reg` of `bank`, the state a read would return. */
  peek(bank: number, reg: number): number {
    if (reg === BANK_SEL) return this.bankSel;
    return (bank ? this.sensor : this.dsp)[reg & 0xff];
  }

  private store(reg: number, value: number): void {
    if (reg === BANK_SEL) {
      this.bankSel = value;
      return;
    }
    const bank = this.bank;
    if (bank === BANK_SENSOR) {
      if (SENSOR_READ_ONLY.has(reg)) return;
      if (reg === REG_COM7 && value & 0x80) {
        // SRST: every register to its default, the bit does not stay set.
        this.resetRegisters();
        this.onReset?.();
        this.onRegisterWrite?.(bank, reg, value);
        return;
      }
      this.sensor[reg] = value;
    } else {
      this.dsp[reg] = value;
    }
    this.onRegisterWrite?.(bank, reg, value);
  }

  // ── I2CDevice (SCCB) ────────────────────────────────────────────────────

  start(_read: boolean): void {
    // Each write phase begins with a register pointer; a read phase uses the
    // pointer the previous write phase left.
    this.expectPointer = true;
  }

  writeByte(value: number): boolean {
    const v = value & 0xff;
    if (this.expectPointer) {
      this.pointer = v;
      this.expectPointer = false;
    } else {
      this.store(this.pointer, v);
    }
    return true;
  }

  readByte(): number {
    return this.peek(this.bank, this.pointer);
  }

  stop(): void {
    this.expectPointer = true;
  }

  boardReset(): void {
    this.expectPointer = true;
  }

  dumpRegisters(): Uint8Array {
    return (this.bank ? this.sensor : this.dsp).slice();
  }

  // ── What a driver programmed, decoded ───────────────────────────────────

  /** Output width in pixels: {ZMHH[1:0], ZMOW[7:0]} x 4 (datasheet 0x5A/0x5C). */
  get outputWidth(): number {
    return (this.dsp[REG_ZMOW] | ((this.dsp[REG_ZMHH] & 0x03) << 8)) * 4;
  }

  /** Output height in pixels: {ZMHH[2], ZMOH[7:0]} x 4 (datasheet 0x5B/0x5C). */
  get outputHeight(): number {
    return (this.dsp[REG_ZMOH] | (((this.dsp[REG_ZMHH] >> 2) & 0x01) << 8)) * 4;
  }

  /** DVP output format, IMAGE_MODE (0xDA): bit 4 JPEG, else bits 3:2. */
  get outputFormat(): Ov2640Format {
    const m = this.dsp[REG_IMAGE_MODE];
    if (m & 0x10) return 'jpeg';
    switch ((m >> 2) & 0x03) {
      case 1: return 'raw10';
      case 2: return 'rgb565';
      default: return 'yuv422';
    }
  }

  get colorBar(): boolean {
    return (this.sensor[REG_COM7] & 0x02) !== 0;
  }

  /** COM2[4]: software standby, the clock keeps running, registers are kept. */
  get standby(): boolean {
    return (this.sensor[REG_COM2] & 0x10) !== 0;
  }

  // ── Host frame ──────────────────────────────────────────────────────────

  setFrame(frame: Ov2640Frame | null): void {
    this.latest = frame;
  }

  get frame(): Ov2640Frame | null {
    return this.latest;
  }
}

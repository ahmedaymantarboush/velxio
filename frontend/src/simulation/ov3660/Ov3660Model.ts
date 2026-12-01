/**
 * OV3660 SCCB register model (OmniVision OV3660 3 MP color CMOS sensor, the
 * camera the ESP32-S3-CAM N16R8 board from Fut Electronics carries).
 *
 * Grounded in esp32-camera's own driver (component espressif/esp32-camera,
 * sensors/ov3660.c and sensors/private_include/ov3660_regs.h), which is the
 * only public description of this part's register map: OmniVision keeps the
 * OV3660 datasheet under NDA, so unlike Ov2640Model there is no register list
 * with power-on defaults to copy. Everything the driver reads or writes is
 * modelled; a register the driver never touches reads 0x00.
 *
 * What is modelled:
 *   - SCCB slave ID 0x78 write / 0x79 read, i.e. 7-bit address 0x3C, and the
 *     16-bit register address every OV3660 access uses: a write phase is
 *     [addr_hi, addr_lo, value], a read phase is [addr_hi, addr_lo] followed
 *     by the read (SCCB_Read16 / SCCB_Write16 in the driver's sccb.c).
 *   - Read-only identity: PIDH 0x300A = 0x36, PIDL 0x300B = 0x60, the
 *     OV3660_PID that ov3660_probe() compares against.
 *   - SYSTEM_CTROL0 (0x3008) bit 7: software reset. Every register returns to
 *     its power-on value and the bit reads back 0 (the driver writes 0x82 and
 *     then its whole init table over the top).
 *   - The registers the driver programs, stored and read back: the output
 *     window and size (X_ADDR_ST/END, X_OUTPUT_SIZE, X_TOTAL_SIZE, X_OFFSET,
 *     0x3800 to 0x3813), the DVP format (FORMAT_CTRL 0x501F, FORMAT_CTRL00
 *     0x4300), the JPEG compression block (0x4400 to 0x440E), the PLL
 *     (0x303A to 0x303D) and the status registers the driver decodes
 *     (ISP_CONTROL_01 0x5001, TIMING_TC_REG20/21, PRE_ISP_TEST_SETTING_1).
 *   - Derived settings: output size, DVP output format, JPEG compression
 *     quality, scale enable, colour bar and flip/mirror.
 *
 * Not modelled, on purpose: the pixel pipeline, the DVP timing, what the PLL
 * registers do to the clock rates, and the multi-byte read burst a real SCCB
 * master can make (the driver reads one byte at a time).
 */
import type { I2CDevice } from '../I2CBusManager';

/** SCCB address: 0x78 write / 0x79 read in 8-bit form (OV3660_SCCB_ADDR). */
export const OV3660_ADDRESS = 0x3c;

// Register map (ov3660_regs.h).
export const REG_SYSTEM_CTROL0 = 0x3008; // Bit[7]: software reset
export const REG_JPEG_SETUP_A = 0x3002; // written only by the JPEG table
export const REG_JPEG_SETUP_B = 0x3006; // written only by the JPEG table
export const REG_PIDH = 0x300a;
export const REG_PIDL = 0x300b;
export const REG_X_OUTPUT_SIZE_H = 0x3808; // Bit[3:0]: width[11:8]
export const REG_X_OUTPUT_SIZE_L = 0x3809;
export const REG_Y_OUTPUT_SIZE_H = 0x380a; // Bit[2:0]: height[10:8]
export const REG_Y_OUTPUT_SIZE_L = 0x380b;
export const REG_TIMING_TC_REG20 = 0x3820; // Bit[2:1]: vertical flip
export const REG_TIMING_TC_REG21 = 0x3821; // Bit[2:1]: horizontal mirror
export const REG_FORMAT_CTRL00 = 0x4300; // DVP output format
export const REG_COMPRESSION_CTRL07 = 0x4407; // Bit[5:0]: JPEG quality
export const REG_ISP_CONTROL_01 = 0x5001; // Bit[5]: scale enable
export const REG_FORMAT_CTRL = 0x501f; // Bit[2:0]: format select
export const REG_PRE_ISP_TEST_SETTING_1 = 0x503d; // Bit[7]: test pattern

export const PID_HIGH = 0x36;
export const PID_LOW = 0x60;

/** DVP output formats the driver's format tables program (sensor_fmt_*). */
export type Ov3660Format = 'yuv422' | 'y8' | 'rgb565' | 'raw';

/** The registers a write cannot change: the sensor's identity. */
const READ_ONLY = new Set([REG_PIDH, REG_PIDL]);

export interface Ov3660Frame {
  /** The bytes the host injected (a JPEG from the webcam or a picked file). */
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Ov3660Options {
  /** Address override. The part has one fixed ID, 0x78/0x79. */
  address?: number;
}

export class Ov3660 implements I2CDevice {
  public address: number;
  /** The whole 16-bit register address space; unlisted registers read 0. */
  private readonly regs = new Uint8Array(0x10000);
  private pointer = 0;
  /** Bytes of the register address still to come in this write phase (0..2). */
  private addrBytes = 0;
  /** Where a read phase starts; a burst walks on from there. */
  private readPointer = 0;
  private latest: Ov3660Frame | null = null;

  /** Called after a write, with the register and the value stored. */
  onRegisterWrite: ((reg: number, value: number) => void) | null = null;
  /** Called when the chip returns to its power-on values (SRST or RESETB). */
  onReset: (() => void) | null = null;

  constructor(opts: Ov3660Options = {}) {
    this.address = (opts.address ?? OV3660_ADDRESS) & 0x7f;
    this.resetRegisters();
  }

  // ── Register file ───────────────────────────────────────────────────────

  private resetRegisters(): void {
    this.regs.fill(0);
    this.regs[REG_PIDH] = PID_HIGH;
    this.regs[REG_PIDL] = PID_LOW;
    this.pointer = 0;
    this.addrBytes = 0;
    this.readPointer = 0;
  }

  /** RESETB pulled low (or the module unplugged): a complete reset. */
  hardwareReset(): void {
    this.resetRegisters();
    this.onReset?.();
  }

  /** Register `reg`, the state a read would return. */
  peek(reg: number): number {
    return this.regs[reg & 0xffff];
  }

  private store(reg: number, value: number): void {
    if (READ_ONLY.has(reg)) return;
    if (reg === REG_SYSTEM_CTROL0 && value & 0x80) {
      // Software reset: defaults back, and the bit itself does not stay set.
      this.resetRegisters();
      this.onReset?.();
      this.onRegisterWrite?.(reg, value);
      return;
    }
    this.regs[reg] = value;
    this.onRegisterWrite?.(reg, value);
  }

  // ── I2CDevice (SCCB) ────────────────────────────────────────────────────

  start(read: boolean): void {
    if (!read) {
      // A write phase begins with the 16-bit register address.
      this.addrBytes = 0;
    } else {
      // A read phase answers from where the address phase left the pointer.
      this.readPointer = this.pointer;
    }
  }

  writeByte(value: number): boolean {
    const v = value & 0xff;
    if (this.addrBytes === 0) {
      this.pointer = (v << 8) & 0xffff;
      this.addrBytes = 1;
      return true;
    }
    if (this.addrBytes === 1) {
      this.pointer = (this.pointer & 0xff00) | v;
      this.addrBytes = 2;
      return true;
    }
    this.store(this.pointer, v);
    // A real SCCB write burst walks the address on; the driver sends one byte.
    this.pointer = (this.pointer + 1) & 0xffff;
    return true;
  }

  readByte(): number {
    const v = this.regs[this.readPointer];
    this.readPointer = (this.readPointer + 1) & 0xffff;
    return v;
  }

  stop(): void {
    this.addrBytes = 0;
  }

  /** The MCU was reset; the sensor kept its supply, so its registers stay. */
  boardReset(): void {
    this.addrBytes = 0;
    this.readPointer = this.pointer;
  }

  dumpRegisters(): Uint8Array {
    return this.regs.slice();
  }

  // ── What a driver programmed, decoded ───────────────────────────────────

  /** DVP output width: X_OUTPUT_SIZE (0x3808/0x3809), 12 bits. */
  get outputWidth(): number {
    return ((this.regs[REG_X_OUTPUT_SIZE_H] & 0x0f) << 8) | this.regs[REG_X_OUTPUT_SIZE_L];
  }

  /** DVP output height: Y_OUTPUT_SIZE (0x380A/0x380B), 11 bits. */
  get outputHeight(): number {
    return ((this.regs[REG_Y_OUTPUT_SIZE_H] & 0x07) << 8) | this.regs[REG_Y_OUTPUT_SIZE_L];
  }

  /** DVP bus format, FORMAT_CTRL00 (0x4300), the values the driver writes. */
  get outputFormat(): Ov3660Format {
    switch (this.regs[REG_FORMAT_CTRL00]) {
      case 0x30:
        return 'yuv422'; // sensor_fmt_yuv422 and sensor_fmt_jpeg: YUYV
      case 0x10:
        return 'y8'; // sensor_fmt_grayscale
      case 0x61:
        return 'rgb565'; // sensor_fmt_rgb565
      default:
        return 'raw'; // sensor_fmt_raw writes 0x00
    }
  }

  /**
   * JPEG compression on. The driver selects it by writing the two setup
   * registers only its JPEG table writes (0x3002 = 0x00, 0x3006 = 0xFF); the
   * format registers look the same as YUV422 either way.
   */
  get jpeg(): boolean {
    return this.regs[REG_JPEG_SETUP_A] === 0x00 && this.regs[REG_JPEG_SETUP_B] === 0xff;
  }

  /** JPEG quality the compression block holds, COMPRESSION_CTRL07 bits 5:0. */
  get jpegQuality(): number {
    return this.regs[REG_COMPRESSION_CTRL07] & 0x3f;
  }

  /** ISP_CONTROL_01[5]: the ISP scaler is on (a size below the window). */
  get scaleEnabled(): boolean {
    return (this.regs[REG_ISP_CONTROL_01] & 0x20) !== 0;
  }

  /** PRE_ISP_TEST_SETTING_1[7]: the colour-bar test pattern instead of pixels. */
  get colorBar(): boolean {
    return (this.regs[REG_PRE_ISP_TEST_SETTING_1] & 0x80) !== 0;
  }

  /** TIMING_TC_REG21 bits 2:1: horizontal mirror. */
  get hmirror(): boolean {
    return (this.regs[REG_TIMING_TC_REG21] & 0x06) !== 0;
  }

  /** TIMING_TC_REG20 bits 2:1: vertical flip. */
  get vflip(): boolean {
    return (this.regs[REG_TIMING_TC_REG20] & 0x06) !== 0;
  }

  // ── Host frame ──────────────────────────────────────────────────────────

  setFrame(frame: Ov3660Frame | null): void {
    this.latest = frame;
  }

  get frame(): Ov3660Frame | null {
    return this.latest;
  }
}

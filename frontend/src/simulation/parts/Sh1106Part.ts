/**
 * Sh1106Part.ts — the SH1106 1.3" I2C OLED module (GND/VCC/SCL/SDA).
 *
 * Modelled from the Sino Wealth/Sinowealth SH1106 datasheet (rev 1.1, "132 X 64
 * Dot Matrix OLED/PLED Segment/Common Driver with Controller"), not from the
 * SSD1306: the two chips look alike on the bus and differ in what decides the
 * picture.
 *
 *  - RAM is 132 columns x 8 pages (datasheet "Display Data RAM"), and the glass
 *    shows 128 of them. A 1.3" module wires the glass to SEG2..SEG129, so a
 *    driver adds a 2 column offset (Adafruit_SH110X `_page_start_offset`,
 *    U8g2 `default_x_offset` = 2) to every column address it sets.
 *  - Page addressing only. There is no 0x20 memory-mode command and no 0x21 /
 *    0x22 window: the column counter counts up "until address 131 is accessed"
 *    and stays there, it never wraps to the next page, so a driver sets page
 *    and column again for every page ("Column Address", p.15).
 *  - 0xAD / 0x8A|0x8B is the DC-DC control (8Bh on = power-on default); the
 *    internal pump is what lights the panel on a module without an external
 *    VPP, so display-on with the pump off leaves the glass dark (Table 8).
 *  - 0xE0 / 0xEE read-modify-write; 0x30-0x33 pump voltage; 0xE3 NOP.
 *  - 0x8D (SSD1306 charge pump) does not exist here: a driver that sends it
 *    is an SSD1306 driver on an SH1106 and the picture is wrong on the bench.
 *
 * The transport is the generic I2C write sink: on a QEMU board (ESP32-S3) the
 * worker's `i2c-write-sink` ACKs the address and echoes every write phase, and
 * this core draws from the echo, exactly as for the SSD1306.
 */
import { PartSimulationRegistry } from './PartSimulationRegistry';
import { attachI2cPart, parseI2cAddress } from './i2cPart';
import type { I2CDevice } from '../I2CBusManager';
import { useSimulatorStore } from '../../store/useSimulatorStore';

/** RAM width in columns (datasheet: 132 X 64 bits). */
export const SH1106_RAM_COLS = 132;
/** Columns of the glass on a 1.3" module, and the first RAM column it shows. */
export const SH1106_GLASS_COLS = 128;
export const SH1106_GLASS_OFFSET = 2;

export class SH1106Core {
  /** 8 pages x 132 columns; byte `page * 132 + col` holds 8 vertical pixels. */
  readonly ram = new Uint8Array(SH1106_RAM_COLS * 8);

  // Address counters (reset: column 0, page 0).
  col = 0;
  page = 0;
  // Read-modify-write: the column to return to at End (0xEE).
  private rmw = false;
  private rmwCol = 0;
  // A read of RAM needs one dummy read after the column is set (datasheet 24).
  private dummyPending = false;

  // Reset values (datasheet "Reset Circuit"): display off, contrast 0x80,
  // normal segment (ADC 0) and COM scan, start line 0, DC-DC selected.
  displayOn = false;
  dcdcOn = true;
  contrast = 0x80;
  inverse = false;
  entireOn = false;
  adc = false; // 0xA1 sets it
  comReverse = false; // 0xC8 sets it
  displayOffset = 0;
  startLine = 0;
  // Accepted and kept, with no effect on the picture of a 64-row module.
  multiplex = 0x3f;
  clockDiv = 0x50;
  precharge = 0x22;
  comPads = 0x12;
  vcomh = 0x35;
  pump = 0x32;

  private cmdBuf: number[] = [];
  private cmdWant = 0;

  /** Parameter bytes that follow a command (datasheet command table). */
  static cmdParams(cmd: number): number {
    switch (cmd) {
      case 0x81: // contrast
      case 0xa8: // multiplex ratio
      case 0xad: // DC-DC control mode
      case 0xd3: // display offset
      case 0xd5: // clock divide / oscillator
      case 0xd9: // pre-charge / dis-charge
      case 0xda: // common pads hardware configuration
      case 0xdb: // VCOM deselect level
        return 1;
      default:
        return 0;
    }
  }

  /** The MCU restarted: drop a half-received command, keep RAM and state. */
  resetCommand(): void {
    this.cmdBuf = [];
    this.cmdWant = 0;
  }

  writeData(value: number): void {
    if (this.col < SH1106_RAM_COLS) this.ram[this.page * SH1106_RAM_COLS + this.col] = value;
    // The counter stops at 131 and never wraps (datasheet, Column Address).
    if (this.col < SH1106_RAM_COLS - 1) this.col++;
  }

  /** Read Display Data: one dummy read after the column is set, then RAM. */
  readData(): number {
    if (this.dummyPending) {
      this.dummyPending = false;
      return 0;
    }
    const v = this.col < SH1106_RAM_COLS ? this.ram[this.page * SH1106_RAM_COLS + this.col] : 0;
    // In read-modify-write the counter moves on writes only.
    if (!this.rmw && this.col < SH1106_RAM_COLS - 1) this.col++;
    return v;
  }

  /** Read Status: BUSY (D7) never set, ON/OFF (D6) is high while the display is off. */
  readStatus(): number {
    return this.displayOn ? 0x00 : 0x40;
  }

  writeCommand(value: number): void {
    if (this.cmdWant > 0) {
      this.cmdBuf.push(value);
      this.cmdWant--;
      if (this.cmdWant === 0) this.applyCmd();
      return;
    }
    this.cmdBuf = [value];
    this.cmdWant = SH1106Core.cmdParams(value);
    if (this.cmdWant === 0) this.applyCmd();
  }

  private applyCmd(): void {
    const [cmd, p] = this.cmdBuf;
    if (cmd <= 0x0f) {
      this.col = (this.col & 0xf0) | (cmd & 0x0f);
      this.dummyPending = true;
    } else if (cmd <= 0x1f) {
      this.col = (this.col & 0x0f) | ((cmd & 0x0f) << 4);
      this.dummyPending = true;
    } else if (cmd >= 0x30 && cmd <= 0x33) {
      this.pump = cmd;
    } else if (cmd >= 0x40 && cmd <= 0x7f) {
      this.startLine = cmd & 0x3f;
    } else if (cmd >= 0xb0 && cmd <= 0xb7) {
      this.page = cmd & 0x07;
    } else {
      switch (cmd) {
        case 0x81:
          this.contrast = p;
          break;
        case 0xa0:
        case 0xa1:
          this.adc = cmd === 0xa1;
          break;
        case 0xa4:
        case 0xa5:
          this.entireOn = cmd === 0xa5;
          break;
        case 0xa6:
        case 0xa7:
          this.inverse = cmd === 0xa7;
          break;
        case 0xa8:
          this.multiplex = p & 0x3f;
          break;
        case 0xad:
          // Second byte 0x8A = DC-DC off, 0x8B = on (bit 0 is the D of the table).
          if ((p & 0xfe) === 0x8a) this.dcdcOn = (p & 1) === 1;
          break;
        case 0xae:
        case 0xaf:
          this.displayOn = cmd === 0xaf;
          break;
        case 0xc0:
        case 0xc8:
          this.comReverse = cmd === 0xc8;
          break;
        case 0xd3:
          this.displayOffset = p & 0x3f;
          break;
        case 0xd5:
          this.clockDiv = p;
          break;
        case 0xd9:
          this.precharge = p;
          break;
        case 0xda:
          this.comPads = p;
          break;
        case 0xdb:
          this.vcomh = p;
          break;
        case 0xe0:
          this.rmw = true;
          this.rmwCol = this.col;
          break;
        case 0xee:
          this.rmw = false;
          this.col = this.rmwCol;
          break;
        default:
          // 0xE3 NOP and anything the datasheet does not list ("Do not use any
          // other command"): no effect.
          break;
      }
    }
  }

  /** Is the OLED driven? DC-DC and display on (datasheet Table 8). */
  get lit(): boolean {
    return this.displayOn && this.dcdcOn;
  }

  /** Brightness of a lit pixel, 0..1 (same contrast model as the SSD1306 part). */
  brightness(): number {
    const DIMMEST = 0.3;
    if (this.contrast >= 0x80) return 1;
    return DIMMEST + ((1 - DIMMEST) * this.contrast) / 0x80;
  }

  /**
   * The RAM column that drives glass column x. Segment SEGn is column n with
   * ADC 0 and column 131-n with ADC 1 (Table 7); the glass of a 1.3" module
   * starts at SEG129 on its left edge, which is where the drivers' offset of 2
   * comes from (ADC 1: x = col - 2) and why a driver that picks ADC 0 uses
   * offset 0 and a mirrored picture (x = 129 - col).
   */
  columnAt(x: number): number {
    return this.adc ? x + SH1106_GLASS_OFFSET : SH1106_GLASS_OFFSET + SH1106_GLASS_COLS - 1 - x;
  }

  /** What the glass shows: 128 x 64 booleans, row-major. */
  glass(): Uint8Array {
    const out = new Uint8Array(SH1106_GLASS_COLS * 64);
    if (!this.lit) return out;
    const flip = this.inverse ? 1 : 0;
    for (let y = 0; y < 64; y++) {
      // Same COM mapping as every 64-row panel: COM(63-y) drives glass row y,
      // scan direction and offset pick the display row, the start line the RAM row.
      const com = 63 - y;
      const displayRow = ((this.comReverse ? 63 - com : com) + this.displayOffset) & 63;
      const ramRow = (displayRow + this.startLine) & 63;
      const base = (ramRow >> 3) * SH1106_RAM_COLS;
      const bit = ramRow & 7;
      for (let x = 0; x < SH1106_GLASS_COLS; x++) {
        const b = (this.ram[base + this.columnAt(x)] >> bit) & 1;
        out[y * SH1106_GLASS_COLS + x] = this.entireOn || (b ^ flip) === 1 ? 1 : 0;
      }
    }
    return out;
  }

  /** Push the glass to the element's `imageData` and `redraw()`. */
  syncElement(element: HTMLElement): void {
    const el = element as unknown as { imageData?: ImageData; redraw?: () => void };
    if (!el) return;
    let img = el.imageData;
    if (!img || img.width !== 128 || img.height !== 64) {
      try {
        img = new ImageData(128, 64);
      } catch {
        return;
      }
    }
    const level = this.brightness();
    const r = Math.round(200 * level);
    const g = Math.round(230 * level);
    const b = Math.round(255 * level);
    const px = img.data;
    const glass = this.glass();
    for (let i = 0; i < glass.length; i++) {
      const lit = glass[i] === 1;
      px[i * 4] = lit ? r : 0;
      px[i * 4 + 1] = lit ? g : 0;
      px[i * 4 + 2] = lit ? b : 0;
      px[i * 4 + 3] = 255;
    }
    el.imageData = img;
    if (typeof el.redraw === 'function') el.redraw();
  }
}

/** One panel per part on the canvas: a re-attach does not power the module down. */
const panels = new WeakMap<object, SH1106Core>();

export function sh1106CoreFor(element: object): SH1106Core {
  let core = panels.get(element);
  if (!core) {
    core = new SH1106Core();
    panels.set(element, core);
  }
  core.resetCommand();
  return core;
}

/**
 * The I2C side: slave address 0111100 + SA0 (datasheet "I2C-bus interface"),
 * then control bytes. Co = bit 7 (another control byte follows the next data
 * byte), D/C# = bit 6. A cleared Co ends the control bytes: the rest of the
 * transaction is data (or commands) for the last D/C#.
 */
export class VirtualSH1106 implements I2CDevice {
  address: number;
  private readonly core: SH1106Core;
  private readonly element: HTMLElement;
  private expectControl = true;
  private co = false;
  private isData = false;
  private dirty = false;
  private rafId: number | null = null;

  constructor(address: number, element: HTMLElement) {
    this.address = address;
    this.element = element;
    this.core = sh1106CoreFor(element);
  }

  get panel(): SH1106Core {
    return this.core;
  }

  writeByte(value: number): boolean {
    if (this.expectControl) {
      this.co = (value & 0x80) !== 0;
      this.isData = (value & 0x40) !== 0;
      this.expectControl = false;
      return true;
    }
    if (this.isData) this.core.writeData(value);
    else this.core.writeCommand(value);
    if (this.co) this.expectControl = true;
    this.dirty = true;
    return true;
  }

  readByte(): number {
    return this.isData ? this.core.readData() : this.core.readStatus();
  }

  stop(): void {
    this.expectControl = true;
    if (!this.dirty) return;
    if (this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.flush();
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.flush();
    });
  }

  boardReset(): void {
    this.expectControl = true;
    this.core.resetCommand();
  }

  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.core.syncElement(this.element);
  }

  dispose(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.flush();
  }
}

PartSimulationRegistry.register('sh1106', {
  attachEvents: (element, simulator, _getPin, componentId) => {
    const { components } = useSimulatorStore.getState();
    const comp = components.find((c) => c.id === componentId);
    // SA0 low = 0x3C, high = 0x3D (datasheet); the property lets a project pick.
    let addr = parseI2cAddress(comp?.properties?.i2cAddress, 0x3c);
    if (addr !== 0x3c && addr !== 0x3d) addr = 0x3c;
    const device = new VirtualSH1106(addr, element);
    const part = attachI2cPart({
      simulator,
      componentId,
      device,
      pins: { scl: 'SCL', sda: 'SDA' },
      // QEMU boards: the generic write sink ACKs and echoes, this copy draws.
      worker: {
        type: 'i2c-write-sink',
        echo: (data) => {
          data.forEach((b: number) => device.writeByte(b));
          device.stop();
        },
      },
    });
    return () => {
      part.dispose();
      device.dispose();
    };
  },
});

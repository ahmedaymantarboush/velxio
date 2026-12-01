/**
 * A fake Web Serial port wired to a fake ESP32-S3 ROM bootloader / flasher
 * stub, speaking the real SLIP command protocol, so the REAL esptool-js
 * (Transport + ESPLoader) can be driven end to end in Node.
 *
 * Models what matters for a flash:
 *  - the CH340-style auto-reset circuit: the chip enters the ROM download
 *    mode only when RTS releases EN while DTR holds GPIO0 low; any other
 *    reset boots the "app", which is silent on the bootloader protocol;
 *  - SYNC, READ_REG (chip magic, flash id), WRITE_REG, SPI_ATTACH,
 *    SPI_SET_PARAMS, MEM_BEGIN/DATA/END (stub upload, then "OHAI"),
 *    CHANGE_BAUDRATE, FLASH_DEFL_BEGIN/DATA/END (zlib inflate into a
 *    16 MB flash array), SPI_FLASH_MD5 (hex in ROM, raw bytes in the stub),
 *    ERASE_FLASH.
 * It records DTR/RTS changes and baud rates so a test can assert them.
 */
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

const END = 0xc0;
const ESC = 0xdb;

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function slipEncode(p: Uint8Array): Uint8Array {
  const out: number[] = [END];
  for (const b of p) {
    if (b === END) out.push(ESC, 0xdc);
    else if (b === ESC) out.push(ESC, 0xdd);
    else out.push(b);
  }
  out.push(END);
  return Uint8Array.from(out);
}

export interface FakeChipOptions {
  /** Value of the chip-detect magic register (0x40001000). S3 = 9. */
  magic?: number;
  /** SPI flash size byte of the JEDEC id (0x18 = 16 MB, 0x16 = 4 MB). */
  flashSizeId?: number;
  /** Refuse to ever answer (a board that never reaches the bootloader). */
  dead?: boolean;
}

export class FakeEspChip {
  flash = new Uint8Array(16 * 1024 * 1024).fill(0xff);
  stubRunning = false;
  inDownloadMode = false;
  stubUploads: { offset: number; size: number }[] = [];
  log: string[] = [];
  private regs = new Map<number, number>();
  private rx: number[] = [];
  private inFrame = false;
  private esc = false;
  private defl: { offset: number; blocks: number; chunks: Uint8Array[]; uncSize: number } | null = null;
  private memEntry = 0;

  private opts: FakeChipOptions;
  constructor(opts: FakeChipOptions = {}) {
    this.opts = opts;
  }

  /** Host -> chip bytes. Returns chip -> host bytes to deliver. */
  receive(bytes: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const b of bytes) {
      if (b === END) {
        if (this.inFrame && this.rx.length) {
          const resp = this.handle(Uint8Array.from(this.rx));
          if (resp) out.push(...resp);
        }
        this.rx = [];
        this.inFrame = true;
        this.esc = false;
      } else if (this.inFrame) {
        if (this.esc) {
          this.rx.push(b === 0xdc ? END : b === 0xdd ? ESC : b);
          this.esc = false;
        } else if (b === ESC) this.esc = true;
        else this.rx.push(b);
      }
    }
    return out;
  }

  /** Chip left reset: with GPIO0 low it is in the ROM downloader. */
  bootedFromReset(gpio0Low: boolean) {
    this.stubRunning = false;
    this.defl = null;
    this.inDownloadMode = gpio0Low && !this.opts.dead;
    this.rx = [];
    this.inFrame = false;
    this.log.push(gpio0Low ? 'reset: download mode' : 'reset: app boot');
  }

  private reply(op: number, val: number, data: Uint8Array, ok = true): Uint8Array[] {
    const status = this.stubRunning ? [ok ? 0 : 1, 0] : [ok ? 0 : 1, 0, 0, 0];
    const body = new Uint8Array(8 + data.length + status.length);
    body[0] = 1;
    body[1] = op;
    const len = data.length + status.length;
    body[2] = len & 0xff;
    body[3] = len >> 8;
    body[4] = val & 0xff;
    body[5] = (val >>> 8) & 0xff;
    body[6] = (val >>> 16) & 0xff;
    body[7] = (val >>> 24) & 0xff;
    body.set(data, 8);
    body.set(status, 8 + data.length);
    return [slipEncode(body)];
  }

  private handle(p: Uint8Array): Uint8Array[] | null {
    if (!this.inDownloadMode || p.length < 8 || p[0] !== 0) return null;
    const op = p[1];
    const data = p.subarray(8);
    switch (op) {
      case 0x08: // SYNC
        this.log.push('SYNC');
        // The ROM answers a SYNC eight times, with a non-zero value; the stub
        // answers with zero (esptool-js uses that to tell them apart).
        return Array.from({ length: 8 }, () => this.reply(op, this.stubRunning ? 0 : 0x0100, new Uint8Array(0))[0]);
      case 0x0a: {
        // READ_REG
        const addr = u32(data, 0);
        let v = this.regs.get(addr) ?? 0;
        if (addr === 0x40001000) v = this.opts.magic ?? 9;
        // ESP32 eFuse window: the S3 ROM faults here, so the flasher must not read it.
        if ((this.opts.magic ?? 9) === 9 && addr >= 0x3ff5a000 && addr < 0x3ff5b000) this.log.push('BAD_S3_REG_READ');
        return this.reply(op, v, new Uint8Array(0));
      }
      case 0x09: {
        // WRITE_REG
        const addr = u32(data, 0);
        let val = u32(data, 4);
        // SPI CMD register (base 0x60002000): the USR bit self-clears and a
        // JEDEC-id read leaves the id in W0 (+0x58).
        const spiBase = [0x60002000, 0x3ff42000].find((b) => addr === b);
        if (spiBase !== undefined) {
          val &= ~(1 << 18);
          this.regs.set(spiBase + 0x58, ((this.opts.flashSizeId ?? 0x18) << 16) | 0x40ef);
        }
        this.regs.set(addr, val);
        return this.reply(op, 0, new Uint8Array(0));
      }
      case 0x0d: // SPI_ATTACH
      case 0x0b: // SPI_SET_PARAMS
        this.log.push(op === 0x0d ? 'SPI_ATTACH' : 'SPI_SET_PARAMS');
        return this.reply(op, 0, new Uint8Array(0));
      case 0x05: // MEM_BEGIN
        this.stubUploads.push({ offset: u32(data, 12), size: u32(data, 0) });
        return this.reply(op, 0, new Uint8Array(0));
      case 0x07: // MEM_DATA
        return this.reply(op, 0, new Uint8Array(0));
      case 0x06: {
        // MEM_END: entrypoint != 0 runs the stub, which announces itself.
        this.memEntry = u32(data, 4);
        const r = this.reply(op, 0, new Uint8Array(0));
        if (this.memEntry) {
          this.stubRunning = true;
          this.log.push('STUB_RUN');
          r.push(slipEncode(new TextEncoder().encode('OHAI')));
        }
        return r;
      }
      case 0x0f: // CHANGE_BAUDRATE
        this.log.push(`CHANGE_BAUD ${u32(data, 0)}`);
        this.pendingBaud = u32(data, 0);
        return this.reply(op, 0, new Uint8Array(0));
      case 0x10: {
        // FLASH_DEFL_BEGIN: size, blocks, blocksize, offset
        this.defl = { uncSize: u32(data, 0), blocks: u32(data, 4), offset: u32(data, 12), chunks: [] };
        this.log.push(`DEFL_BEGIN off=0x${this.defl.offset.toString(16)} size=${this.defl.uncSize}`);
        return this.reply(op, 0, new Uint8Array(0));
      }
      case 0x11: {
        // FLASH_DEFL_DATA: len, seq, 0, 0, payload
        const d = this.defl;
        if (!d) return this.reply(op, 0, new Uint8Array(0), false);
        const len = u32(data, 0);
        d.chunks.push(data.slice(16, 16 + len));
        if (d.chunks.length === d.blocks) {
          const total = d.chunks.reduce((n, c) => n + c.length, 0);
          const comp = new Uint8Array(total);
          let o = 0;
          for (const c of d.chunks) {
            comp.set(c, o);
            o += c.length;
          }
          const raw = new Uint8Array(inflateSync(comp));
          this.flash.set(raw.subarray(0, d.uncSize), d.offset);
          this.log.push(`WROTE ${d.uncSize} @0x${d.offset.toString(16)}`);
        }
        return this.reply(op, 0, new Uint8Array(0));
      }
      case 0x12: // FLASH_DEFL_END
        this.log.push('DEFL_END');
        return this.reply(op, 0, new Uint8Array(0));
      case 0x13: {
        // SPI_FLASH_MD5: addr, size
        const addr = u32(data, 0);
        const size = u32(data, 4);
        const h = createHash('md5').update(this.flash.subarray(addr, addr + size));
        const digest = h.digest();
        const payload = this.stubRunning
          ? new Uint8Array(digest)
          : new TextEncoder().encode(Buffer.from(digest).toString('hex'));
        return this.reply(op, 0, payload);
      }
      case 0xd0: // ERASE_FLASH
        this.flash.fill(0xff);
        this.log.push('ERASE_FLASH');
        return this.reply(op, 0, new Uint8Array(0));
      default:
        this.log.push(`UNKNOWN_OP 0x${op.toString(16)}`);
        return this.reply(op, 0, new Uint8Array(0), false);
    }
  }
  pendingBaud = 0;
}

export interface FakePortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

/** A Web Serial `SerialPort` look-alike in front of a FakeEspChip. */
export class FakeSerialPort {
  opens: number[] = [];
  signals: { dtr: boolean; rts: boolean }[] = [];
  closed = true;
  private dtr = false;
  private rts = false;
  private ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;

  chip: FakeEspChip;
  private info: FakePortInfo;
  // Default identity: a CH340 (1a86:7523).
  constructor(chip: FakeEspChip, info: FakePortInfo = { usbVendorId: 0x1a86, usbProductId: 0x7523 }) {
    this.chip = chip;
    this.info = info;
  }

  getInfo() {
    return this.info;
  }

  async open(o: { baudRate: number }) {
    this.opens.push(o.baudRate);
    this.closed = false;
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.ctrl = c;
      },
      cancel: () => {
        this.ctrl = null;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        for (const frame of this.chip.receive(chunk)) {
          // Deliver asynchronously, like a real UART.
          setTimeout(() => this.ctrl?.enqueue(frame), 0);
        }
        // After CHANGE_BAUDRATE the chip talks at the new rate; the stream
        // survives because the host reopens the port at that rate.
      },
    });
  }

  async close() {
    this.closed = true;
    try {
      this.ctrl?.close();
    } catch {
      /* already closed */
    }
    this.ctrl = null;
    this.readable = null;
    this.writable = null;
  }

  async setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean }) {
    if (s.dataTerminalReady !== undefined) this.dtr = s.dataTerminalReady;
    if (s.requestToSend !== undefined) this.rts = s.requestToSend;
    this.signals.push({ dtr: this.dtr, rts: this.rts });
    this.onSignals(s.requestToSend !== undefined);
  }

  private prevRts = false;
  private onSignals(rtsChanged: boolean) {
    // RTS -> EN (high RTS holds the chip in reset); DTR -> GPIO0 (high DTR
    // pulls it low). The chip samples GPIO0 as EN is released.
    if (rtsChanged && this.prevRts && !this.rts) this.chip.bootedFromReset(this.dtr);
    this.prevRts = this.rts;
  }
}

/**
 * The web flasher against the REAL ESP32-S3 ROM bootloader running in the
 * patched QEMU, over a TCP bridge standing in for the CH340 serial port.
 * Skipped unless QEMU_UART_PORT is set (see
 * esp32s3-i2s-fixtures/harness/web_flash_qemu_bridge.py and WEB_FLASH.md).
 *
 *   QEMU_UART_PORT=7777 QEMU_FLASH_FILE=/tmp/flash16.bin npx vitest run src/__tests__/espWebFlasher.qemu.test.ts
 */
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEspWebFlasher } from '../lib/espWebFlasher';
import type { WebFlashProgress } from '../lib/proWebFlash';

const PORT = Number(process.env.QEMU_UART_PORT || 0);
const FLASH_FILE = process.env.QEMU_FLASH_FILE || '';
const FIXTURE = path.resolve(__dirname, '../../../esp32s3-i2s-fixtures/out/ledc_motor.flash.bin');

/** A Web Serial port over a TCP socket. DTR/RTS go nowhere: QEMU is already in the ROM downloader. */
class SocketSerialPort {
  sock: net.Socket | null = null;
  signals: string[] = [];
  opens: number[] = [];
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
  private pending: Uint8Array[] = [];
  private port: number;
  constructor(port: number) {
    this.port = port;
  }
  getInfo() {
    return { usbVendorId: 0x1a86, usbProductId: 0x7523 };
  }
  async connectSocket() {
    this.sock = net.connect(this.port, '127.0.0.1');
    this.sock.on('data', (d) => {
      const u = new Uint8Array(d);
      if (this.ctrl) this.ctrl.enqueue(u);
      else this.pending.push(u);
    });
    await new Promise<void>((res, rej) => {
      this.sock!.once('connect', () => res());
      this.sock!.once('error', rej);
    });
  }
  async open(o: { baudRate: number }) {
    this.opens.push(o.baudRate);
    if (!this.sock) await this.connectSocket();
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.ctrl = c;
        for (const p of this.pending) c.enqueue(p);
        this.pending = [];
      },
      cancel: () => {
        this.ctrl = null;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.sock!.write(chunk);
      },
    });
  }
  async close() {
    this.readable = null;
    this.writable = null;
    this.ctrl = null;
    // Keep the socket across the baud-rate reopen; the test closes it at the end.
  }
  async setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean }) {
    this.signals.push(JSON.stringify(s));
  }
  end() {
    this.sock?.end();
  }
}

describe.skipIf(!PORT)('espWebFlasher against the real S3 ROM in QEMU', () => {
  it('flashes ledc_motor.flash.bin and the flash file holds it', async () => {
    const image = new Uint8Array(readFileSync(FIXTURE));
    const port = new SocketSerialPort(PORT);
    const flasher = createEspWebFlasher({
      getSerial: () => ({ requestPort: async () => port }),
      loadEsptool: async () => {
        const mod = await import('esptool-js');
        // Emulated ROM answers in ~200 ms; esptool-js waits only 200 ms for
        // the MEM_END ack. Real silicon answers in a few ms. Test-only change.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const proto = (mod.ESPLoader as any).prototype;
        if (process.env.QEMU_NO_STUB) {
          // The emulated SPI flash controller faults under the stub; use the ROM's own flash commands.
          proto.runStub = async function () {
            return this;
          };
          proto.changeBaud = async function () {};
          proto.readFlashId = async function () {
            return 0xc84018;
          };
        }
        proto.memFinish = async function (entry: number) {
          const isEntry = entry === 0 ? 1 : 0;
          const pkt = this._appendArray(this._intToByteArray(isEntry), this._intToByteArray(entry));
          await this.checkCommand('leave RAM download mode', this.ESP_MEM_END, pkt, undefined, undefined, 5000);
        };
        return mod as never;
      },
    });
    const lines: string[] = [];
    const res = await flasher.flash({
      boardId: 'q',
      boardKind: 'esp32-s3-cam',
      binaryBase64: Buffer.from(image).toString('base64'),
      onProgress: (p: WebFlashProgress) => p.line && lines.push(p.line),
      signal: new AbortController().signal,
    });
    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
    expect(res.chipName).toBe('ESP32-S3');
    expect(lines.join('\n')).toMatch(/verified/);
    port.end();
    await new Promise((r) => setTimeout(r, 3000));
    if (FLASH_FILE) {
      const flash = new Uint8Array(readFileSync(FLASH_FILE));
      // 0x8000 partition table and 0x10000 app are byte-identical.
      expect(Buffer.from(flash.subarray(0x8000, 0x9000)).equals(Buffer.from(image.subarray(0x8000, 0x9000)))).toBe(true);
      expect(Buffer.from(flash.subarray(0x10000, 0x10000 + 0x8000)).equals(Buffer.from(image.subarray(0x10000, 0x18000)))).toBe(true);
    }
  }, 240000);
});

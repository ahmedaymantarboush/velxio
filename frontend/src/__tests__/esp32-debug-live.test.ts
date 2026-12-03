/**
 * Live debugger test: the REAL esp32_worker.py + libqemu-xtensa + gdbstub,
 * driven through Esp32DebugClient and the backtrace code. Skipped unless
 * VELXIO_QEMU_LIB points at libqemu-xtensa.so (and python3 can run the worker):
 *
 *   VELXIO_QEMU_LIB=/path/libqemu-xtensa.so [LD_LIBRARY_PATH=...] npx vitest run src/__tests__/esp32-debug-live.test.ts
 *
 * Firmware: esp32s3-i2s-fixtures/out/gpio_toggle (flash image + ELF).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { Esp32DebugClient, type StopInfo } from '../simulation/Esp32DebugClient';
import { elfFunctionSymbols, elfObjectSymbols, functionAt } from '../utils/elfSymbols';
import { xtensaBacktrace, xtensaNamedRegisters } from '../utils/xtensaDebug';

const LIB = process.env.VELXIO_QEMU_LIB ?? '';
const root = path.resolve(__dirname, '../../..');
const fixture = path.join(root, 'esp32s3-i2s-fixtures/out/gpio_toggle');
const live = LIB && fs.existsSync(LIB) && fs.existsSync(fixture + '.flash.bin');

/** A WebSocket look-alike over a TCP socket to the gdbstub. */
function installTcpSocket(port: number) {
  class TcpWs {
    binaryType = 'arraybuffer';
    readyState = 0;
    static OPEN = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private sock: net.Socket;
    constructor(_url: string) {
      this.sock = net.connect(port, '127.0.0.1', () => { this.readyState = 1; this.onopen?.(); });
      this.sock.on('data', (d) => this.onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer }));
      this.sock.on('close', () => this.onclose?.());
      this.sock.on('error', () => this.onerror?.());
    }
    send(b: Uint8Array) { this.sock.write(b); }
    close() { this.sock.destroy(); }
  }
  (globalThis as Record<string, unknown>).WebSocket = TcpWs;
}

describe.skipIf(!live)('debugger against the real worker and gdbstub', () => {
  const port = 47200 + Math.floor(Math.random() * 500);
  let worker: ChildProcess | undefined;
  const client = (() => {
    installTcpSocket(port);
    return new Esp32DebugClient({ onState: () => {}, onError: () => {} });
  })();
  const stops: StopInfo[] = [];
  let stopWaiter: ((s: StopInfo) => void) | null = null;
  (client as unknown as { events: { onStop: (s: StopInfo) => void } }).events.onStop = (s) => {
    stops.push(s);
    stopWaiter?.(s);
  };
  const nextStop = () => new Promise<StopInfo>((res, rej) => {
    const t = setTimeout(() => rej(new Error('no stop within 20 s')), 20000);
    stopWaiter = (s) => { clearTimeout(t); res(s); };
  });
  const elf = new Uint8Array(fs.readFileSync(fixture + '.elf'));
  const funcs = elfFunctionSymbols(elf);
  const objs = elfObjectSymbols(elf);

  afterAll(() => { client.disconnect(); worker?.kill('SIGKILL'); });

  it('starts halted, and the stub answers', async () => {
    const cfg = {
      lib_path: LIB,
      firmware_b64: fs.readFileSync(fixture + '.flash.bin').toString('base64'),
      machine: 'esp32s3-picsimlab',
      debug: { port, halt: true },
    };
    worker = spawn('python3', ['app/services/esp32_worker.py'], {
      cwd: path.join(root, 'backend'),
      env: { ...process.env, PYTHONPATH: path.join(root, 'backend') },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    worker.stdin!.write(JSON.stringify(cfg) + '\n');
    // connect (retry while the stub comes up)
    for (let i = 0; i < 40; i++) {
      const up = await new Promise<boolean>((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
      if (up) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    client.connect('ws://unused');
    for (let i = 0; i < 40 && client.state !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 250));
    expect(client.state).toBe('stopped');
    expect(await client.listCores()).toEqual([1, 2]);
  }, 60000);

  it('breaks at a function, names registers, and walks the call chain from the entry', async () => {
    expect(funcs.length).toBeGreaterThan(100);
    const delay = funcs.find((f) => f.name === 'vTaskDelay')!;
    await client.addBreakpoint(delay.addr);
    const stop = nextStop();
    void client.resume();
    expect((await stop).signal).toBe(5);
    const regs = await client.readRegisters();
    expect(regs[0]).toBe(delay.addr);
    const names = xtensaNamedRegisters(regs).map((r) => r.name);
    expect(names.slice(0, 3)).toEqual(['pc', 'a0', 'a1']);
    const bt = await xtensaBacktrace(regs, { readMemory: (a, n) => client.readMemory(a, n) });
    const chain = bt.frames.map((f) => functionAt(funcs, f.pc)?.name);
    expect(chain.slice(0, 3)).toEqual(['vTaskDelay', 'i2c_task', 'vPortTaskWrapper']);
    expect(bt.note).toBe('end of stack');
  }, 60000);

  it('keeps the same chain after the function has set up its frame', async () => {
    await client.step();
    const regs = await client.readRegisters();
    const fn = functionAt(funcs, regs[0])!;
    expect(fn.name).toBe('vTaskDelay');
    const bt = await xtensaBacktrace(regs, { readMemory: (a, n) => client.readMemory(a, n) });
    const chain = bt.frames.map((f) => functionAt(funcs, f.pc)?.name);
    expect(chain.slice(0, 3)).toEqual(['vTaskDelay', 'i2c_task', 'vPortTaskWrapper']);
    expect(bt.note).toBe('end of stack');
  }, 60000);

  it('stops on a write to a variable (watchpoint) and reports which address', async () => {
    const tick = objs.find((o) => o.name === 'xTickCount')!;
    expect(tick).toBeTruthy();
    const delay = funcs.find((f) => f.name === 'vTaskDelay')!;
    await client.removeBreakpoint(delay.addr);
    await client.addWatchpoint('write', tick.addr, 4);
    const before = await client.readMemory(tick.addr, 4);
    const stop = nextStop();
    void client.resume();
    const s = await stop;
    expect(s.watch?.addr).toBe(tick.addr);
    expect(s.watch?.kind).toBe('write');
    // QEMU reports the stop BEFORE the store lands: the value is still the old one,
    // and one step later it has changed.
    const atStop = await client.readMemory(tick.addr, 4);
    expect(Buffer.from(atStop).equals(Buffer.from(before))).toBe(true);
    const pc0 = (await client.readRegisters())[0];
    await client.step(pc0);
    const after = await client.readMemory(tick.addr, 4);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(false);
    // Step must be ONE instruction (a store is 2 or 3 bytes; two would be 4+).
    const pc1 = (await client.readRegisters())[0];
    expect(pc1 - pc0).toBeGreaterThanOrEqual(2);
    expect(pc1 - pc0).toBeLessThanOrEqual(3);
    await client.removeWatchpoint('write', tick.addr, 4);
  }, 60000);

  it('selects CPU1 and reads its registers', async () => {
    await client.selectCore(2);
    const regs = await client.readRegisters();
    expect(regs.length).toBeGreaterThan(100);
    await client.selectCore(1);
  }, 30000);
});

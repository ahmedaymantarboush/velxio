/**
 * Debugger through the REAL FastAPI app: simulation websocket starts the worker
 * (start_esp32 with debug), then the real Esp32DebugClient talks RSP over the
 * /api/simulation/esp32-debug/{id} websocket proxy, as the panel does in the
 * browser. Skipped unless VELXIO_QEMU_LIB and the gpio_toggle fixture exist.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WS from 'ws';
import { Esp32DebugClient, type StopInfo } from '../simulation/Esp32DebugClient';
import { elfFunctionSymbols, elfObjectSymbols } from '../utils/elfSymbols';

const LIB = process.env.VELXIO_QEMU_LIB ?? '';
const root = path.resolve(__dirname, '../../..');
const fixture = path.join(root, 'esp32s3-i2s-fixtures/out/gpio_toggle');
const live = LIB && fs.existsSync(LIB) && fs.existsSync(fixture + '.flash.bin');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!live)('debugger through the FastAPI websocket proxy', () => {
  const port = 8100 + Math.floor(Math.random() * 500);
  const id = 'e2e-' + Math.random().toString(36).slice(2);
  let api: ChildProcess | undefined;
  let sim: WS | undefined;
  let lastErr = '';
  const simLog: string[] = [];
  const stops: StopInfo[] = [];
  let waiter: ((s: StopInfo) => void) | null = null;
  (globalThis as Record<string, unknown>).WebSocket = WS;
  const client = new Esp32DebugClient({ onState: () => {}, onError: (m) => { lastErr = m; } });
  (client as unknown as { events: { onStop: (s: StopInfo) => void } }).events.onStop = (s) => { stops.push(s); waiter?.(s); };
  const nextStop = () => new Promise<StopInfo>((res, rej) => {
    const t = setTimeout(() => rej(new Error('no stop within 20 s')), 20000);
    waiter = (s) => { clearTimeout(t); res(s); };
  });
  const elf = new Uint8Array(fs.readFileSync(fixture + '.elf'));
  const funcs = elfFunctionSymbols(elf);
  const objs = elfObjectSymbols(elf);

  afterAll(() => { client.disconnect(); sim?.close(); api?.kill('SIGKILL'); });

  it('start, break, watch, step one instruction, continue', async () => {
    api = spawn('python3', ['-m', 'uvicorn', 'app.main:app', '--port', String(port)], {
      cwd: path.join(root, 'backend'), env: { ...process.env, QEMU_ESP32_LIB: LIB }, stdio: ['ignore', fs.openSync(path.join(os.tmpdir(), 'velxio-debug-proxy-api.log'), 'w'), fs.openSync(path.join(os.tmpdir(), 'velxio-debug-proxy-api.log'), 'a')],
    });
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/docs`)).ok) break; } catch { /* not up */ }
      await sleep(500);
    }
    sim = new WS(`ws://127.0.0.1:${port}/api/simulation/ws/${id}`);
    sim.on('message', (m) => { simLog.push(String(m).slice(0, 300)); });
    await new Promise((r, j) => { sim!.on('open', r); sim!.on('error', j); });
    sim.send(JSON.stringify({ type: 'start_esp32', data: {
      board: 'esp32-s3', firmware_b64: fs.readFileSync(fixture + '.flash.bin').toString('base64'),
      debug: true, debug_halt: true, sensors: [], wifi_enabled: false,
    } }));
    // the panel retries while the stub comes up
    for (let i = 0; i < 40 && client.state !== 'stopped'; i++) {
      if (client.state === 'disconnected') client.connect(`ws://127.0.0.1:${port}/api/simulation/esp32-debug/${id}`);
      await sleep(500);
    }
    expect(client.state, lastErr + ' | sim: ' + simLog.filter((m) => !m.includes('serial')).slice(0, 6).join(' ; ')).toBe('stopped');

    const delay = funcs.find((f) => f.name === 'vTaskDelay')!;
    await client.addBreakpoint(delay.addr);
    let stop = nextStop();
    void client.resume();
    await stop;
    expect((await client.readRegisters())[0]).toBe(delay.addr);

    const tick = objs.find((o) => o.name === 'xTickCount')!;
    await client.removeBreakpoint(delay.addr);
    await client.addWatchpoint('write', tick.addr, 4);
    stop = nextStop();
    void client.resume();
    const w = await stop;
    expect(w.watch?.addr).toBe(tick.addr);
    const before = await client.readMemory(tick.addr, 4);
    const pc0 = (await client.readRegisters())[0];
    await client.step(pc0);
    const pc1 = (await client.readRegisters())[0];
    expect(pc1 - pc0).toBeGreaterThanOrEqual(2);
    expect(pc1 - pc0).toBeLessThanOrEqual(3);
    expect(Buffer.from(await client.readMemory(tick.addr, 4)).equals(Buffer.from(before))).toBe(false);
    stop = nextStop();
    void client.resume(pc1);
    expect((await stop).watch?.addr).toBe(tick.addr);
  }, 120000);
});

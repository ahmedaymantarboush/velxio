/**
 * Join test: real QEMU lib + real esp32_worker.py <-> I2sBroker <-> the real
 * MAX98357A / INMP441 part logic. Gated: runs only when I2S_JOIN_LIB (path to
 * libqemu-xtensa.so), I2S_JOIN_FW_TX and I2S_JOIN_FW_RX (4MB padded fixture
 * images) are set. Not part of the normal suite.
 *   I2S_JOIN_LIB=... I2S_JOIN_FW_TX=... I2S_JOIN_FW_RX=... npx vitest run src/__tests__/i2s-join.e2e.test.ts
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { i2sBroker, type I2sTxEvent, type I2sRxRequest } from '../simulation/buses/i2sBroker';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/AudioParts';

const LIB = process.env.I2S_JOIN_LIB;
const FW_TX = process.env.I2S_JOIN_FW_TX;
const FW_RX = process.env.I2S_JOIN_FW_RX;
const run = LIB && FW_TX && FW_RX ? describe : describe.skip;
const BACKEND = path.resolve(__dirname, '../../../backend');

function runWorker(fw: string, secs: number, onEvent: (e: any, send: (c: object) => void) => void): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn('python3', ['app/services/esp32_worker.py'], { cwd: BACKEND, stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.write(JSON.stringify({ lib_path: LIB, machine: 'esp32s3-picsimlab', firmware_b64: readFileSync(fw).toString('base64') }) + '\n');
    const send = (c: object) => p.stdin.write(JSON.stringify(c) + '\n');
    let uart = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let e: any;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'uart_tx') {
          const v = e.byte ?? e.value ?? e.data;
          uart += typeof v === 'number' ? String.fromCharCode(v & 255) : String(v);
        }
        onEvent(e, send);
      }
    });
    p.stderr.on('data', () => {});
    setTimeout(() => { p.kill(); resolve(uart); }, secs * 1000);
  });
}

const hz = (x: number[], fs: number) => {
  let zc = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) zc++;
  return zc / (x.length / fs);
};

run('I2S join: worker <-> broker <-> parts', () => {
  it('guest TX -> broker -> two MAX98357A (left, right) hear 440 / 880 Hz', async () => {
    i2sBroker.clear();
    const pins: Record<string, number> = { BCLK: 5, LRC: 6, DIN: 7 };
    const mk = (id: string, sdMode: string) => {
      const vols: number[] = [];
      const el: any = { sdMode, vdd: 5, gain: 'float', loadOhms: 4 };
      Object.defineProperty(el, 'lastOutput', { set: (o: any) => { for (const v of o.volts) vols.push(v); el.fs = o.sampleRate; } });
      PartSimulationRegistry.get('max98357a')!.attachEvents!(el, {} as any, (n: string) => pins[n] ?? null, id);
      return { vols, el };
    };
    const L = mk('ampL', 'left');
    const R = mk('ampR', 'right');
    let reached = 0;
    await runWorker(FW_TX!, 12, (e) => {
      if (e.type === 'i2s_frame') reached += i2sBroker.ingestTx('b1', e as I2sTxEvent);
    });
    expect(reached).toBeGreaterThan(100);
    const start = (v: number[]) => v.findIndex((x) => x !== 0);
    const l = L.vols.slice(start(L.vols));
    const r = R.vols.slice(start(R.vols));
    const fl = hz(l, L.el.fs), fr = hz(r, R.el.fs);
    console.log('JOIN TX', { blocks: reached, fs: L.el.fs, left_hz: fl, right_hz: fr, peakL: l.reduce((a, b) => Math.max(a, b), 0), peakR: r.reduce((a, b) => Math.max(a, b), 0) });
    expect(Math.abs(fl - 440)).toBeLessThan(15);
    expect(Math.abs(fr - 880)).toBeLessThan(30);
  }, 60000);

  it('INMP441 -> broker -> worker i2s_rx -> guest rx_mic prints the tone', async () => {
    i2sBroker.clear();
    const pins: Record<string, number> = { SCK: 15, WS: 16, SD: 17 };
    const el: any = { source: 'tone', frequency: 1000, spl: 94, lr: 'left', powered: true };
    PartSimulationRegistry.get('inmp441')!.attachEvents!(el, {} as any, (n: string) => pins[n] ?? null, 'mic1');
    let send: ((c: object) => void) | null = null;
    i2sBroker.bindBoard('b1', (port, rate, _bits, channels, pcm) => send?.({ cmd: 'i2s_rx', port, rate, channels, pcm }));
    let served = 0;
    const uart = await runWorker(FW_RX!, 12, (e, s) => {
      send = s;
      if (e.type === 'i2s_rx_request' && i2sBroker.serveRx('b1', e as I2sRxRequest)) served++;
    });
    console.log('JOIN RX', { served, uart: uart.slice(-300) });
    expect(served).toBeGreaterThan(10);
    expect(uart).toMatch(/\d/);
  }, 60000);
});

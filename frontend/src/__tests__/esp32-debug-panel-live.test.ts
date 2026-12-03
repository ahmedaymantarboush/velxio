// @vitest-environment jsdom
/**
 * The debug PANEL (rendered in jsdom) against the REAL worker + libqemu + gdbstub.
 * Skipped unless VELXIO_QEMU_LIB points at libqemu-xtensa.so. See esp32-debug-live.test.ts.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../simulation/Esp32Bridge', () => ({ apiBase: () => 'http://unused/api' }));
vi.mock('../store/useSimulatorStore', () => ({ getEsp32Bridge: () => ({ clientId: 'c', debugRequested: false, debugHalt: true }) }));

import { Esp32DebugPanel } from '../components/debug/Esp32DebugPanel';
import { useDebugStore } from '../store/useDebugStore';
import { elfFunctionSymbols, elfObjectSymbols } from '../utils/elfSymbols';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

const LIB = process.env.VELXIO_QEMU_LIB ?? '';
const root = path.resolve(__dirname, '../../..');
const fixture = path.join(root, 'esp32s3-i2s-fixtures/out/gpio_toggle');
const live = LIB && fs.existsSync(LIB) && fs.existsSync(fixture + '.flash.bin');

describe.skipIf(!live)('debug panel against the real worker', () => {
  const port = 47800 + Math.floor(Math.random() * 500);
  let worker: ChildProcess | undefined;
  afterAll(() => worker?.kill('SIGKILL'));

  it('shows call stack, named registers, watch and memory from a real stop', async () => {
    class TcpWs {
      binaryType = 'arraybuffer'; readyState = 0; static OPEN = 1;
      onopen: (() => void) | null = null; onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      onclose: (() => void) | null = null; onerror: (() => void) | null = null;
      private sock: net.Socket;
      constructor(_u: string) {
        this.sock = net.connect(port, '127.0.0.1', () => { this.readyState = 1; this.onopen?.(); });
        this.sock.on('data', (d) => this.onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer }));
        this.sock.on('close', () => this.onclose?.());
        this.sock.on('error', () => this.onerror?.());
      }
      send(b: Uint8Array) { this.sock.write(b); }
      close() { this.sock.destroy(); }
    }
    (globalThis as Record<string, unknown>).WebSocket = TcpWs;
    (TcpWs as unknown as { OPEN: number }).OPEN = 1;

    const elf = new Uint8Array(fs.readFileSync(fixture + '.elf'));
    const funcs = elfFunctionSymbols(elf);
    useDebugStore.getState().setSymbols(funcs, 'elf');
    useDebugStore.getState().setDataSymbols(elfObjectSymbols(elf));
    const delay = funcs.find((f) => f.name === 'vTaskDelay')!;
    useDebugStore.getState().addBreakpoint({ addr: delay.addr, label: 'vTaskDelay' });

    worker = spawn('python3', ['app/services/esp32_worker.py'], {
      cwd: path.join(root, 'backend'), env: { ...process.env, PYTHONPATH: path.join(root, 'backend') }, stdio: ['pipe', 'ignore', 'ignore'],
    });
    worker.stdin!.write(JSON.stringify({
      lib_path: LIB, firmware_b64: fs.readFileSync(fixture + '.flash.bin').toString('base64'),
      machine: 'esp32s3-picsimlab', debug: { port, halt: true },
    }) + '\n');
    for (let i = 0; i < 40; i++) {
      const up = await new Promise<boolean>((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
      if (up) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const rt = createRoot(host);
    await act(async () => { rt.render(createElement(Esp32DebugPanel, { boardId: 'b', onClose: () => {} })); });
    const click = async (label: string) => {
      const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === label);
      expect(btn, `button ${label}`).toBeTruthy();
      await act(async () => { btn!.click(); });
    };
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 80; i++) { if (cond()) return; await act(async () => { await new Promise((r) => setTimeout(r, 250)); }); }
      throw new Error('timed out: ' + what + '\n' + host.textContent);
    };
    await click('Enable debugging');
    await click('Connect');
    await until(() => host.textContent!.includes('Call stack'), 'call stack');
    const t = host.textContent!;
    expect(t).toContain('#0');
    expect(t).toMatch(/vTaskDelay[\s\S]*i2c_task[\s\S]*vPortTaskWrapper/);
    expect(t).toMatch(/a1=0x[0-9a-f]{8}/);
    expect(t).toMatch(/windowbase=/);

    // watch a variable by name, memory by name, continue, and see why it stopped
    const setInput = async (ph: string, v: string) => {
      const el = [...host.querySelectorAll('input')].find((i) => i.placeholder.startsWith(ph)) as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    await click('Add'); // empty breakpoint input: harmless
    await setInput('variable name', 'xTickCount');
    await click('Watch');
    await until(() => host.textContent!.includes('xTickCount'), 'watch row');
    await setInput('address, variable', 'xTickCount');
    await click('Show');
    await until(() => host.querySelector('.esp32-debug-hexrow') !== null, 'hexdump');
    await click('Continue');
    await until(() => host.textContent!.includes('stopped before a write of xTickCount'), 'watch stop');
    expect(host.textContent).toMatch(/xTickCount0x3fc95888 write0x[0-9a-f]+/);
    await act(async () => { rt.unmount(); });
  }, 120000);
});

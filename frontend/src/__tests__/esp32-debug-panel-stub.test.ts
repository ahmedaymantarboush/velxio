// @vitest-environment jsdom
/**
 * Always-on panel test against a fake stub that, like QEMU's, keeps one entry
 * per Z packet it receives (duplicates stack). Guards two panel behaviours:
 *  - the panel re-applies its lists at every stop and must not send a second Z;
 *  - a breakpoint/watch removed while the guest runs is disarmed at the next stop.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../simulation/Esp32Bridge', () => ({ apiBase: () => 'http://unused/api' }));
vi.mock('../store/useSimulatorStore', () => ({ getEsp32Bridge: () => ({ clientId: 'c', debugRequested: false, debugHalt: true }) }));

import { Esp32DebugPanel } from '../components/debug/Esp32DebugPanel';
import { useDebugStore } from '../store/useDebugStore';
import { rspEncode } from '../simulation/Esp32DebugClient';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

const sent: string[] = [];
const armed = new Map<string, number>(); // 'Z0,addr' / 'Z2,addr,len' -> how many the stub holds
let sock: FakeWs | null = null;

class FakeWs {
  static OPEN = 1;
  binaryType = 'arraybuffer';
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_u: string) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    sock = this;
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  reply(p: string) {
    const b = rspEncode(p);
    queueMicrotask(() => this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }));
  }
  send(bytes: Uint8Array) {
    if (bytes.length === 1) return; // interrupt
    const t = new TextDecoder().decode(bytes);
    const p = t.slice(1, t.lastIndexOf('#'));
    sent.push(p);
    if (p === 'c' || p === 's') return; // runs until the test stops it
    const m = /^([Zz])([0-4]),(.*)$/.exec(p);
    if (m) {
      const key = `Z${m[2]},${m[3]}`;
      const n = armed.get(key) ?? 0;
      if (m[1] === 'Z') armed.set(key, n + 1);
      else if (n > 1) armed.set(key, n - 1);
      else armed.delete(key);
      return this.reply('OK');
    }
    if (p === '?') return this.reply('S05');
    if (p === 'g') return this.reply('00'.repeat(4 * 80));
    if (p.startsWith('m')) return this.reply('00'.repeat(parseInt(p.split(',')[1], 16)));
    if (p === 'qfThreadInfo') return this.reply('m1,2');
    if (p === 'qsThreadInfo') return this.reply('l');
    if (/^H[gc]/.test(p)) return this.reply('OK');
    return this.reply('');
  }
  close() {}
  stop() { this.reply('T05thread:01;'); }
}

const tick = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe('debug panel arming (fake stub with stacking duplicates)', () => {
  it('re-applying at each stop sends each Z once; removals made while running land at the next stop', async () => {
    (globalThis as Record<string, unknown>).WebSocket = FakeWs;
    const store = useDebugStore.getState();
    store.setSymbols([{ name: 'fn_a', addr: 0x40001000, size: 8 }, { name: 'fn_b', addr: 0x40002000, size: 8 }], 'elf');
    store.setDataSymbols([{ name: 'counter', addr: 0x3fc00010, size: 4 }]);
    store.addBreakpoint({ addr: 0x40001000, label: 'fn_a' });
    store.addBreakpoint({ addr: 0x40002000, label: 'fn_b' });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const rt = createRoot(host);
    await act(async () => { rt.render(createElement(Esp32DebugPanel, { boardId: 'b', onClose: () => {} })); });
    const click = async (label: string) => {
      const b = [...host.querySelectorAll('button')].find((x) => x.textContent === label);
      expect(b, `button ${label}`).toBeTruthy();
      await act(async () => { b!.click(); });
    };
    const setInput = async (ph: string, v: string) => {
      const el = [...host.querySelectorAll('input')].find((i) => i.placeholder.startsWith(ph)) as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const zCount = (k: string) => sent.filter((p) => p === k).length;

    await click('Enable debugging');
    await click('Connect');
    await tick(100); // first stop: apply, auto-continue
    expect(host.textContent).toContain('running');
    expect([...armed.values()]).toEqual([1, 1]);

    sock!.stop(); // second stopped transition
    await tick(100);
    expect(host.textContent).toContain('stopped');
    await setInput('variable name', 'counter');
    await click('Watch');
    await tick();
    await click('Continue');
    await tick();
    sock!.stop(); // third stopped transition: lists re-applied again
    await tick(100);
    expect(zCount('Z0,40001000,1')).toBe(1);
    expect(zCount('Z0,40002000,1')).toBe(1);
    expect(zCount('Z2,3fc00010,4')).toBe(1);
    expect([...armed.values()].every((n) => n === 1)).toBe(true);
    expect(armed.size).toBe(3);

    // resume, then remove fn_a and the watch while the guest runs
    await click('Continue');
    await tick();
    expect(host.textContent).toContain('running');
    const xs = [...host.querySelectorAll('button')].filter((b) => b.textContent === '×' && !b.className.includes('close'));
    const rowOf = (name: string) => xs.find((b) => b.parentElement?.textContent?.includes(name));
    await act(async () => { rowOf('fn_a')!.click(); });
    await act(async () => { rowOf('counter')!.click(); });
    expect(armed.size).toBe(3); // nothing sent while running
    sock!.stop();
    await tick(100);
    expect([...armed.keys()]).toEqual(['Z0,40002000,1']);

    // Reconnect. A removal clicked while the guest runs and then not flushed
    // (the socket drops first) must not fire against the next session, and the
    // new stub must hold nothing from the old one: connect() clears the queue,
    // the client clears its maps on close, and QEMU drops everything on the
    // qSupported prime. (A removal queued while still connecting is dropped
    // harmlessly at the first stop for the same reason: the client no-ops a
    // removal for an entry it does not hold.)
    await click('Continue');
    await tick();
    expect(host.textContent).toContain('running');
    await act(async () => { rowOf('fn_b')!.click(); }); // queued, never flushed
    sock!.readyState = 3;
    await act(async () => { sock!.onclose?.(); });
    armed.clear(); // the old stub session is gone with its socket
    sent.length = 0;
    await tick();
    expect(host.textContent).toContain('Connect');
    useDebugStore.getState().addBreakpoint({ addr: 0x40002000, label: 'fn_b' }); // same address as the queued removal
    await click('Connect');
    await tick(100); // new session: first stop, lists applied, auto-continue
    expect(sent.filter((p) => p.startsWith('z'))).toEqual([]); // queued removal did not fire
    expect(sent.filter((p) => p === 'Z0,40002000,1')).toHaveLength(1);
    expect([...armed.keys()]).toEqual(['Z0,40002000,1']); // nothing left over from the old session
    await act(async () => { rt.unmount(); });
  });
});

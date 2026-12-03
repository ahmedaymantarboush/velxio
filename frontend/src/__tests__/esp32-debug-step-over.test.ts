/** stepOverBlockers / step / resume against a fake socket (always on, no QEMU). */
import { describe, it, expect, beforeAll } from 'vitest';
import { Esp32DebugClient, rspEncode } from '../simulation/Esp32DebugClient';
import type { StopInfo } from '../simulation/Esp32DebugClient';

const le = (n: number) => [0, 8, 16, 24].map((s) => ((n >>> s) & 0xff).toString(16).padStart(2, '0')).join('');

function rig(opts: { pc?: number; failOn?: string } = {}) {
  const sent: string[] = [];
  const stops: StopInfo[] = [];
  const errors: string[] = [];
  let pc = opts.pc ?? 0x1000;
  const client = new Esp32DebugClient({ onState() {}, onStop: (i) => stops.push(i), onError: (m) => errors.push(m) });
  const c = client as unknown as { ws: unknown; dispatch(p: string): void };
  c.ws = {
    readyState: 1,
    close() {},
    send(bytes: Uint8Array) {
      const text = new TextDecoder().decode(bytes);
      const payload = text.slice(1, text.lastIndexOf('#'));
      sent.push(payload);
      let reply = 'OK';
      if (payload === opts.failOn) reply = 'E01';
      else if (payload === 's') {
        pc += 3;
        reply = 'T05thread:01;';
      } else if (payload === 'c') reply = 'T05thread:01;';
      else if (payload === 'g') reply = le(pc);
      queueMicrotask(() => c.dispatch(reply));
    },
  };
  return { client, sent, stops, errors, setPc: (v: number) => (pc = v), getPc: () => pc };
}
const watchStop = (client: Esp32DebugClient) => (client as unknown as { dispatch(p: string): void }).dispatch('T05watch:3fc90000;thread:01;');

beforeAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket ??= { OPEN: 1 };
  void rspEncode;
});

describe('stepOverBlockers', () => {
  it('step after a watch stop executes exactly one instruction and reports it', async () => {
    const r = rig();
    await r.client.addWatchpoint('write', 0x3fc90000, 4);
    watchStop(r.client);
    r.sent.length = 0;
    r.stops.length = 0;
    await r.client.step(0x1000);
    expect(r.sent.filter((p) => p === 's')).toHaveLength(1);
    expect(r.sent).toContain('Z2,3fc90000,4');
    expect(r.getPc()).toBe(0x1003);
    expect(r.stops).toHaveLength(1);
    expect(r.client.state).toBe('stopped');
  });

  it('resume after a watch stop steps once then continues, re-arming first', async () => {
    const r = rig();
    await r.client.addWatchpoint('write', 0x3fc90000, 4);
    watchStop(r.client);
    r.sent.length = 0;
    await r.client.resume(0x1000);
    expect(r.sent.filter((p) => p === 's')).toHaveLength(1);
    expect(r.sent.indexOf('c')).toBeGreaterThan(r.sent.indexOf('Z2,3fc90000,4'));
  });

  it('resume reports a stop when the quiet step lands on a breakpoint', async () => {
    const r = rig();
    await r.client.addBreakpoint(0x1003);
    await r.client.addWatchpoint('write', 0x3fc90000, 4);
    watchStop(r.client);
    r.sent.length = 0;
    r.stops.length = 0;
    await r.client.resume(0x1000);
    expect(r.sent).not.toContain('c');
    expect(r.stops).toHaveLength(1);
  });

  it('does nothing extra without a blocker', async () => {
    const r = rig();
    await r.client.step(0x1000);
    expect(r.sent).toEqual(['s']);
  });

  it('breakpoint at pc with a watchpoint armed: removes, steps, re-adds both', async () => {
    const r = rig();
    await r.client.addBreakpoint(0x1000);
    await r.client.addWatchpoint('access', 0x2000, 8);
    r.sent.length = 0;
    await r.client.step(0x1000);
    expect(r.sent.filter((p) => p === 's')).toHaveLength(1);
    expect(r.sent).toContain('z0,1000,1');
    expect(r.sent).toContain('Z0,1000,1');
    expect(r.sent).toContain('Z4,2000,8');
  });

  it('re-arms in finally when removal fails midway, and the maps match the stub', async () => {
    const r = rig({ failOn: 'z2,3000,4' });
    await r.client.addWatchpoint('write', 0x2000, 4);
    await r.client.addWatchpoint('write', 0x3000, 4);
    watchStop(r.client);
    await expect(r.client.step(0x1000)).rejects.toThrow();
    const w = (r.client as unknown as { watchpoints: Map<string, unknown> }).watchpoints;
    expect([...w.keys()].sort()).toEqual(['write:12288:4', 'write:8192:4']);
    // the one that was removed was added back
    expect(r.sent.filter((p) => p === 'Z2,2000,4')).toHaveLength(2);
  });

  it('disconnect clears breakpoint and watchpoint maps', async () => {
    const r = rig();
    await r.client.addBreakpoint(0x1000);
    await r.client.addWatchpoint('write', 0x2000, 4);
    r.client.disconnect();
    const x = r.client as unknown as { watchpoints: Map<string, unknown>; breakpoints: Set<number> };
    expect(x.watchpoints.size).toBe(0);
    expect(x.breakpoints.size).toBe(0);
  });

  it('arming the same breakpoint or watchpoint twice sends one packet (the panel re-applies its lists at every stop)', async () => {
    const r = rig();
    await r.client.addBreakpoint(0x1000);
    await r.client.addBreakpoint(0x1000);
    await r.client.addWatchpoint('write', 0x2000, 4);
    await r.client.addWatchpoint('write', 0x2000, 4);
    expect(r.sent.filter((p) => p === 'Z0,1000,1')).toHaveLength(1);
    expect(r.sent.filter((p) => p === 'Z2,2000,4')).toHaveLength(1);
  });
});

import { describe, it, expect } from 'vitest';
import { readFreertosTasks } from '../utils/freertosTasks';
import type { ElfFunction } from '../utils/elfSymbols';

// A tiny guest RAM: words written at addresses, everything else zero.
class Ram {
  words = new Map<number, number>();
  bytes = new Map<number, number>();
  w(a: number, v: number) { this.words.set(a, v >>> 0); }
  name(a: number, s: string) { for (let i = 0; i < 16; i++) this.bytes.set(a + i, i < s.length ? s.charCodeAt(i) : 0); }
  read = async (addr: number, len: number): Promise<Uint8Array> => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const a = addr + i;
      const base = a & ~3;
      const word = this.words.get(base);
      const b = this.bytes.get(a);
      out[i] = b !== undefined ? b : word !== undefined ? (word >>> ((a - base) * 8)) & 0xff : 0;
    }
    return out;
  };
}

const sym = (name: string, addr: number, size: number): ElfFunction => ({ name, addr, size });
const TCB = 0x3fc90000;

/** One-item list at `list`; the item lives at `item`, owned by `tcb`. */
function oneItemList(r: Ram, list: number, item: number, tcb: number) {
  r.w(list, 1); r.w(list + 4, list + 8); r.w(list + 12, item); r.w(list + 16, item);
  r.w(item + 4, list + 8); r.w(item + 8, list + 8); r.w(item + 12, tcb); r.w(item + 16, list);
}
function tcb(r: Ram, at: number, name: string, prio: number) { r.w(at + 44, prio); r.name(at + 52, name); }

describe('FreeRTOS task list from guest RAM', () => {
  it('lists running, ready, blocked and suspended tasks from their lists', async () => {
    const r = new Ram();
    tcb(r, TCB, 'main', 1); tcb(r, TCB + 0x100, 'worker', 5); tcb(r, TCB + 0x200, 'sleeper', 3); tcb(r, TCB + 0x300, 'parked', 24);
    const curArr = 0x3fc91000, ready = 0x3fc91100, delayed1 = 0x3fc91400, susp = 0x3fc91500;
    r.w(curArr, TCB);
    oneItemList(r, ready + 20 * 2, 0x3fc92000, TCB);              // main also sits on its ready list
    oneItemList(r, ready + 20 * 5, 0x3fc92100, TCB + 0x100);
    oneItemList(r, delayed1, 0x3fc92200, TCB + 0x200);
    oneItemList(r, susp, 0x3fc92300, TCB + 0x300);
    const res = await readFreertosTasks([
      sym('pxCurrentTCBs', curArr, 4), sym('pxReadyTasksLists', ready, 20 * 25),
      sym('xDelayedTaskList1', delayed1, 20), sym('xSuspendedTaskList', susp, 20),
    ], r.read);
    expect(res.ok).toBe(true);
    const by = Object.fromEntries(res.tasks.map((t) => [t.name, t]));
    expect(by.main).toMatchObject({ state: 'running', core: 0, priority: 1 });
    expect(by.worker).toMatchObject({ state: 'ready', priority: 5 });
    expect(by.sleeper).toMatchObject({ state: 'blocked', priority: 3 });
    expect(by.parked).toMatchObject({ state: 'suspended', priority: 24 });
    expect(res.tasks).toHaveLength(4);
  });

  it('says so when the firmware has no scheduler symbols', async () => {
    const res = await readFreertosTasks([], new Ram().read);
    expect(res.ok).toBe(false);
    expect(res.notes[0]).toMatch(/FreeRTOS/);
  });

  it('does not print garbage names when the TCB layout is not the expected one', async () => {
    const r = new Ram();
    r.w(0x3fc91000, TCB);
    for (let i = 0; i < 80; i++) r.bytes.set(TCB + i, 0x01); // unprintable everywhere
    const res = await readFreertosTasks([sym('pxCurrentTCBs', 0x3fc91000, 4)], r.read);
    expect(res.tasks).toHaveLength(0);
    expect(res.notes.join(' ')).toMatch(/name/);
  });

  it('gives up on a list that never closes instead of walking forever', async () => {
    const r = new Ram();
    tcb(r, TCB, 'main', 1);
    const list = 0x3fc91400, item = 0x3fc92200;
    r.w(list, 1); r.w(list + 12, item);
    r.w(item + 4, item); r.w(item + 12, TCB); // points at itself
    r.w(0x3fc91000, TCB);
    const res = await readFreertosTasks([sym('pxCurrentTCBs', 0x3fc91000, 4), sym('xDelayedTaskList1', list, 20)], r.read);
    expect(res.notes.join(' ')).toMatch(/did not close/);
  });
});

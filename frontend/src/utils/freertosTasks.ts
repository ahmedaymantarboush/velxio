/**
 * The FreeRTOS task list of a running ESP-IDF guest, read out of its own RAM.
 *
 * The kernel keeps every task on one of a few linked lists (ready lists by
 * priority, two delayed lists, the suspended list, the pending-ready list),
 * and `pxCurrentTCBs[core]` names the task each core is executing. All of
 * those are ordinary variables in the program's ELF symbol table, so the
 * panel can walk them with live memory reads (Esp32Bridge.requestMemory)
 * without halting the guest.
 *
 * Layout assumptions (ESP-IDF 5.x, `tskTCB`, no list integrity check bytes):
 *   List_t      { uxNumberOfItems, pxIndex, xListEnd{ itemValue, pxNext, pxPrevious } }   20 bytes
 *   ListItem_t  { itemValue, pxNext, pxPrevious, pvOwner, pxContainer }                   20 bytes
 *   tskTCB      { pxTopOfStack, xStateListItem, xEventListItem, uxPriority, pxStack, pcTaskName[16] }
 * The name offset is checked, not trusted: a TCB whose name is not printable
 * text means this build lays the structure out differently, and the result
 * says so instead of printing garbage names.
 *
 * A task that moves between lists while the walk runs can be listed twice or
 * missed once: the guest is not stopped. The walk is bounded, and a list that
 * does not close within the bound is reported as torn, not followed forever.
 */
import type { ElfFunction } from './elfSymbols';

export type ReadMem = (addr: number, len: number) => Promise<Uint8Array>;

export type TaskState = 'running' | 'ready' | 'blocked' | 'suspended' | 'pending';

export interface FreertosTask {
  name: string;
  priority: number;
  state: TaskState;
  /** The core executing it, for a running task. */
  core?: number;
  tcb: number;
}

export interface FreertosResult {
  ok: boolean;
  tasks: FreertosTask[];
  /** Why the list is absent or partial. Empty when everything read cleanly. */
  notes: string[];
}

const LIST_BYTES = 20;
const MAX_ITEMS_PER_LIST = 64;
const NAME_LEN = 16;
const PRIORITY_OFFSET = 44;
const NAME_OFFSETS = [52, 56, 60];

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const printableName = (b: Uint8Array, o: number): string | null => {
  let s = '';
  for (let i = 0; i < NAME_LEN; i++) {
    const c = b[o + i];
    if (c === 0) return s.length > 0 ? s : null;
    if (c < 0x20 || c > 0x7e) return null;
    s += String.fromCharCode(c);
  }
  return s; // 16 printable characters, no terminator: still a name
};

const find = (symbols: ElfFunction[], name: string) => symbols.find((s) => s.name === name);

/** The Xtensa/RISC-V guest RAM windows live reads may use; anything else is not a TCB. */
const plausible = (a: number) => a >= 0x3c000000 && a < 0x40000000;

export async function readFreertosTasks(dataSymbols: ElfFunction[], read: ReadMem): Promise<FreertosResult> {
  const notes: string[] = [];
  const cur = find(dataSymbols, 'pxCurrentTCBs') ?? find(dataSymbols, 'pxCurrentTCB');
  if (!cur) {
    return { ok: false, tasks: [], notes: ['This firmware has no FreeRTOS scheduler symbols (pxCurrentTCB). Is it a bare-metal build, or is the ELF missing?'] };
  }
  const tasks = new Map<number, FreertosTask>();
  let nameOffset = -1;

  const readTcb = async (tcb: number, state: TaskState, core?: number): Promise<void> => {
    if (!plausible(tcb)) { notes.push(`a task pointer 0x${tcb.toString(16)} is not in RAM`); return; }
    const existing = tasks.get(tcb);
    if (existing) {
      if (state === 'running') { existing.state = 'running'; existing.core = core; }
      return;
    }
    const b = await read(tcb, 80);
    if (nameOffset < 0) {
      for (const o of NAME_OFFSETS) if (printableName(b, o)) { nameOffset = o; break; }
      if (nameOffset < 0) { notes.push("a task's name is not readable text: this build lays out the task control block differently"); return; }
    }
    const name = printableName(b, nameOffset);
    if (!name) { notes.push(`the task at 0x${tcb.toString(16)} has an unreadable name`); return; }
    tasks.set(tcb, { name, priority: u32(b, PRIORITY_OFFSET), state, tcb, ...(core !== undefined ? { core } : {}) });
  };

  // Running: one pointer per core.
  const cores = Math.max(1, Math.min(4, Math.floor((cur.size || 4) / 4)));
  const curBytes = await read(cur.addr, cores * 4);
  const running: Array<[number, number]> = [];
  for (let c = 0; c < cores; c++) running.push([c, u32(curBytes, c * 4)]);

  const walk = async (listAddr: number, state: TaskState, label: string): Promise<void> => {
    const head = await read(listAddr, LIST_BYTES);
    const count = u32(head, 0);
    if (count === 0) return;
    const end = listAddr + 8;
    let it = u32(head, 12);
    for (let n = 0; n < MAX_ITEMS_PER_LIST && it !== end; n++) {
      if (!plausible(it)) { notes.push(`${label}: the list changed while it was read`); return; }
      const item = await read(it, LIST_BYTES);
      const owner = u32(item, 12);
      await readTcb(owner, state);
      it = u32(item, 4);
    }
    if (it !== end) notes.push(`${label}: the list did not close (read while the guest changed it)`);
  };

  const lists: Array<[string, TaskState]> = [
    ['xDelayedTaskList1', 'blocked'], ['xDelayedTaskList2', 'blocked'],
    ['xSuspendedTaskList', 'suspended'], ['xPendingReadyList', 'pending'],
  ];
  const ready = find(dataSymbols, 'pxReadyTasksLists');
  if (ready) {
    const n = Math.max(1, Math.floor(ready.size / LIST_BYTES));
    for (let i = 0; i < n; i++) await walk(ready.addr + i * LIST_BYTES, 'ready', `ready list ${i}`);
  } else {
    notes.push('pxReadyTasksLists is not in the symbol table: ready tasks are missing');
  }
  for (const [name, state] of lists) {
    const s = find(dataSymbols, name);
    if (s) await walk(s.addr, state, name);
  }
  for (const [core, tcb] of running) await readTcb(tcb, 'running', core);

  const order: Record<TaskState, number> = { running: 0, ready: 1, pending: 2, blocked: 3, suspended: 4 };
  const list = [...tasks.values()].sort((a, b) => order[a.state] - order[b.state] || b.priority - a.priority || a.name.localeCompare(b.name));
  return { ok: list.length > 0, tasks: list, notes };
}

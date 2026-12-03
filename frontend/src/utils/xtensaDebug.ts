/**
 * Xtensa (ESP32 / ESP32-S3) debug helpers over QEMU's gdbstub 'g' dump:
 * register names and a windowed-ABI backtrace.
 *
 * The 'g' layout was checked against the embedded QEMU 9.2 on an
 * esp32s3-picsimlab guest (236 registers, 4 bytes each):
 *   0 pc, 1..64 physical AR0..AR63, 65 lbeg, 66 lend, 67 lcount, 68 sar,
 *   69 windowbase, 70 windowstart, 71 configid0, 72 configid1, 73 ps.
 * Indexes past 73 are not named: they stay "x<index>".
 *
 * The current a0..a15 are AR[(windowbase*4 + i) mod 64].
 */

export const XT_PC = 0;
export const XT_AR0 = 1;
export const XT_WINDOWBASE = 69;
export const XT_WINDOWSTART = 70;
export const XT_PS = 73;
const NAMED: Record<number, string> = {
  65: 'lbeg', 66: 'lend', 67: 'lcount', 68: 'sar', 69: 'windowbase', 70: 'windowstart',
  71: 'configid0', 72: 'configid1', 73: 'ps',
};

/** Current window register ai (0..15) as an index into the 'g' array. */
export function xtensaWindowIndex(regs: number[], i: number): number {
  const wb = (regs[XT_WINDOWBASE] ?? 0) & 15;
  return XT_AR0 + ((wb * 4 + i) & 63);
}

export interface NamedReg {
  name: string;
  value: number;
  /** Index in the raw 'g' array, so callers can track changes by index. */
  index: number;
  group: 'core' | 'window' | 'special' | 'other';
}

/**
 * Registers by name: pc, a0..a15 of the current window, the verified special
 * registers, then everything else as x<index> (including the AR slots that
 * are not in the current window, which are "ar<n>").
 */
export function xtensaNamedRegisters(regs: number[]): NamedReg[] {
  if (regs.length < 74) return regs.map((value, index) => ({ name: `x${index}`, value, index, group: 'other' as const }));
  const out: NamedReg[] = [{ name: 'pc', value: regs[XT_PC], index: XT_PC, group: 'core' }];
  const inWindow = new Set<number>();
  for (let i = 0; i < 16; i++) {
    const idx = xtensaWindowIndex(regs, i);
    inWindow.add(idx);
    out.push({ name: `a${i}`, value: regs[idx], index: idx, group: 'window' });
  }
  for (const k of Object.keys(NAMED)) {
    const idx = Number(k);
    out.push({ name: NAMED[idx], value: regs[idx], index: idx, group: 'special' });
  }
  for (let idx = 1; idx < regs.length; idx++) {
    if (inWindow.has(idx) || NAMED[idx]) continue;
    out.push({ name: idx <= 64 ? `ar${idx - 1}` : `x${idx}`, value: regs[idx], index: idx, group: 'other' });
  }
  return out;
}

export interface Frame {
  pc: number;
  sp: number;
  /** Where the frame's registers came from. */
  from: 'registers' | 'stack';
}

export interface BacktraceDeps {
  /** Read `len` bytes of guest memory, or reject. */
  readMemory(addr: number, len: number): Promise<Uint8Array>;
}

const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** A windowed return address carries the call increment in bits 31:30; the real address has bit 30 set (0x40000000 space). */
export function xtensaReturnPc(ra: number): number {
  return (((ra & 0x3fffffff) | 0x40000000) >>> 0);
}
const looksLikeCode = (a: number) => {
  const p = xtensaReturnPc(a);
  return p >= 0x40000000 && p < 0x50000000;
};

/**
 * Walk the call chain.
 *
 * Frame 0 is the stop location. Callers still held in the register file
 * (windowstart bit set) are read from the AR registers; after that the walk
 * follows the spilled base save area on the stack: the caller of a frame
 * whose sp is S has its a0 at [S-16] and its sp (a1) at [S-12]. That layout
 * was checked on a halted guest (the chain ended at a0 = 0 in the task
 * wrapper, a2 held the task function).
 *
 * If the stop is on an `entry` instruction (function not entered yet), the
 * current window still belongs to the caller: frame 0 is the function, and
 * frame 1 is the caller whose return address sits in a4, a8 or a12 with the
 * matching call increment tag.
 *
 * Returns what it could find, and `note` says why it stopped. It never
 * throws.
 */
export async function xtensaBacktrace(
  regs: number[],
  deps: BacktraceDeps,
  opts: { maxFrames?: number } = {},
): Promise<{ frames: Frame[]; note: string }> {
  const max = opts.maxFrames ?? 32;
  const frames: Frame[] = [];
  if (regs.length < 74) return { frames, note: 'no register dump' };
  try {
    const wb = regs[XT_WINDOWBASE] & 15;
    const ws = regs[XT_WINDOWSTART] & 0xffff;
    const a = (i: number) => regs[xtensaWindowIndex(regs, i)];
    const pc0 = regs[XT_PC];

    // Is the stop on an `entry aX, N` that has not run?  (bytes 36 s1 ..: op0=6, s=1)
    let atEntry = false;
    try {
      const b = await deps.readMemory(pc0, 3);
      atEntry = b.length === 3 && b[0] === 0x36 && (b[1] & 0x0f) === 1;
    } catch { /* unreadable: treat as a normal stop */ }

    let pc = pc0;
    let ra: number;
    let sp: number;
    let curWb = wb;
    if (atEntry) {
      frames.push({ pc, sp: a(1), from: 'registers' });
      let found = -1;
      for (const k of [1, 2, 3]) {
        const v = a(4 * k);
        if (looksLikeCode(v) && (v >>> 30) === k) { found = v; break; }
      }
      if (found < 0) return { frames, note: 'at function entry, return address not found' };
      pc = xtensaReturnPc(found);
      ra = a(0);
      sp = a(1);
      frames.push({ pc, sp, from: 'registers' });
    } else {
      ra = a(0);
      sp = a(1);
      frames.push({ pc, sp, from: 'registers' });
    }

    let live = true;
    while (frames.length < max) {
      if (ra === 0 || sp === 0) return { frames, note: 'end of stack' };
      const callinc = ra >>> 30;
      const nextPc = xtensaReturnPc(ra);
      if (!looksLikeCode(ra)) return { frames, note: 'stopped: return address is not code' };
      let nra: number;
      let nsp: number;
      let from: Frame['from'];
      const cw = (curWb - callinc + 16) & 15;
      if (live && callinc > 0 && ((ws >> cw) & 1)) {
        const base = (cw * 4) & 63;
        nra = regs[XT_AR0 + base];
        nsp = regs[XT_AR0 + ((base + 1) & 63)];
        curWb = cw;
        from = 'registers';
      } else {
        live = false;
        const m = await deps.readMemory((sp - 16) >>> 0, 16);
        if (m.length < 16) return { frames, note: 'stopped: stack not readable' };
        nra = u32le(m, 0);
        nsp = u32le(m, 4);
        from = 'stack';
      }
      if (nsp !== 0 && nsp <= sp && from === 'stack') return { frames, note: 'stopped: stack pointer did not grow' };
      frames.push({ pc: nextPc, sp: nsp, from });
      ra = nra;
      sp = nsp;
    }
    return { frames, note: 'frame limit' };
  } catch (e) {
    return { frames, note: `stopped: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * The CPU panel's read path against a real engine.
 *
 * The panel asks the store (`boardCpuSnapshot`) and the store asks whichever
 * simulator is registered for that board. A render full of dashes is either
 * an engine that has nothing to say or a read that never reaches it, and these
 * tests separate the two: a running AVR core must answer with a real PC, SP and
 * cycle count, and a board with no engine must answer null rather than a row
 * of zeros.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getBoardSimulator, boardCpuSnapshot } from '../store/useSimulatorStore';

/** LDI/OUT/RJMP blink: sets pin 13 high, then loops on itself. */
const BLINK_HEX = ':0A0000000FEF04B900E205B9FFCFCD\n:00000001FF\n';

beforeEach(() => {
  let counter = 0;
  let depth = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    if (depth === 0) {
      depth++;
      cb(0);
      depth--;
    }
    return ++counter;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe('boardCpuSnapshot', () => {
  it('reads a real PC, SP and cycle count off the running AVR core', () => {
    const sim = getBoardSimulator('arduino-uno') as unknown as {
      loadHex: (hex: string) => void;
      step: () => void;
    };
    expect(sim).toBeTruthy();
    sim.loadHex(BLINK_HEX);
    for (let i = 0; i < 200; i++) sim.step();

    const snapshot = boardCpuSnapshot('arduino-uno');
    expect(snapshot).not.toBeNull();
    // The blink program runs from 0x0 upward and loops at the end, so a
    // non-zero PC and a non-zero cycle count are the proof the read landed.
    expect(snapshot!.pc).toBeGreaterThan(0);
    expect(snapshot!.pc).toBeLessThan(0x8000);
    expect(snapshot!.cycles).toBeGreaterThan(0);
    // The stack pointer is a real data-space address. avr8js starts it at
    // data.length - 1, and this simulator allocates more than the chip's 2 KB,
    // so the value is 0x20FF on a fresh 328P rather than the datasheet RAMEND.
    expect(snapshot!.sp).toBeGreaterThan(0x0100);
    expect(snapshot!.sp).toBeLessThanOrEqual(0x21ff);
    expect(snapshot!.clockHz).toBe(16_000_000);
  });

  it('answers null for a board no engine is registered for', () => {
    expect(boardCpuSnapshot('a-board-with-no-engine')).toBeNull();
  });
});

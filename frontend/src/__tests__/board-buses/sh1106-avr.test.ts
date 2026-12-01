/**
 * SH1106 1.3" I2C OLED on an Uno: the three tests a part ships
 * (docs/wiki/board-buses-part-authoring.md, "The tests a part must ship"),
 * plus the chip's own rules read straight off the model.
 *
 *  1. Real firmware: U8g2 (U8G2_SH1106_128X64_NONAME_F_HW_I2C) and
 *     Adafruit_SH1106G built with the production toolchain (fixtures/avr-sh1106-*)
 *     draw a frame around the glass and a box, through the store's own
 *     lifecycle and the TWI, and the glass shows exactly those 780 pixels.
 *  2. Negative control: the same Adafruit sketch against a panel strapped to
 *     0x3D. begin(0x3C) sees a NAK and returns false, and nothing is drawn.
 *     A second row decodes the picture without the 2-column offset and shows
 *     that the assertion would catch a model that ignored it.
 *  3. Unwired: SDA and SCL on nothing. The panel is on no wire, nothing is
 *     drawn, and no bus diagnostic is raised for it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.stubGlobal('window', {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
  const id = nextFrame++;
  frames.set(id, cb);
  return id;
});
vi.stubGlobal('cancelAnimationFrame', (id: number) => {
  frames.delete(id);
});
function runFrames(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const cb of due) cb(performance.now());
}

import { useSimulatorStore, getBoardSimulator } from '../../store/useSimulatorStore';
import type { AVRSimulator } from '../../simulation/AVRSimulator';
import { PartSimulationRegistry } from '../../simulation/parts/PartSimulationRegistry';
import '../../simulation/parts';
import { traceDetailed } from '../../simulation/PinTrace';
import { busRegistry } from '../../simulation/buses';
import type { BusDiagnostic } from '../../simulation/buses/types';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}/${name}.ino.hex`, import.meta.url)), 'utf-8');
const U8G2_HEX = fixture('avr-sh1106-u8g2');
const ADAFRUIT_HEX = fixture('avr-sh1106-adafruit');

interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function oledElement(id: string) {
  return {
    id,
    imageData: { width: 128, height: 64, data: new Uint8ClampedArray(128 * 64 * 4) } as Pixels,
    redraw: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getAttribute: () => null,
  };
}

const lit = (el: { imageData: Pixels }, x: number, y: number) => el.imageData.data[(y * 128 + x) * 4] !== 0;
const litCount = (el: { imageData: Pixels }) => {
  let n = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if (lit(el, x, y)) n++;
  return n;
};

let diagnostics: BusDiagnostic[] = [];
let off: (() => void) | undefined;
let rigSeq = 0;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  frames.clear();
  diagnostics = [];
  useSimulatorStore.setState({ components: [], wires: [] } as never);
  off = busRegistry.onDiagnostic((d: BusDiagnostic) => diagnostics.push(d)) as unknown as () => void;
});
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  off?.();
  busRegistry.resetDiagnostics();
  useSimulatorStore.setState({ components: [], wires: [] } as never);
});

/** One Uno of the real store with an SH1106 module wired (or not) to SDA A4 / SCL A5. */
function rig(opts: { wired: boolean; properties?: Record<string, unknown> }) {
  const boardId = `arduino-uno-sh${++rigSeq}`;
  const partId = `${boardId}-oled`;
  const st = useSimulatorStore.getState();
  st.addBoard('arduino-uno', 0, 0, boardId);
  st.setActiveBoardId(boardId);
  const sim = getBoardSimulator(boardId) as unknown as AVRSimulator;
  let out = '';
  sim.onSerialData = (ch: string) => {
    out += ch;
  };
  const el = oledElement(partId);
  const wire = (pin: string, boardPin: string) =>
    useSimulatorStore.getState().addWire({
      id: `${partId}-${pin}`,
      start: { componentId: partId, pinName: pin, x: 0, y: 0 },
      end: { componentId: boardId, pinName: boardPin, x: 0, y: 0 },
      waypoints: [],
      color: '#0a0',
    } as never);
  if (opts.wired) {
    wire('SDA', '18');
    wire('SCL', '19');
  }
  wire('GND', 'GND.1');
  wire('VCC', '5V');
  useSimulatorStore.getState().setComponents([
    { id: partId, metadataId: 'sh1106', x: 0, y: 0, properties: opts.properties ?? {} },
  ] as never);
  const logic = PartSimulationRegistry.get('sh1106')!;
  const getPin = (name: string) => traceDetailed(useSimulatorStore.getState(), partId, name, 0).arduinoPin;
  const cleanup = logic.attachEvents!(el as unknown as HTMLElement, sim as never, getPin, partId);
  cleanups.push(() => {
    cleanup?.();
    useSimulatorStore.getState().removeBoard(boardId);
  });
  return {
    el,
    out: () => out,
    load(hex: string) {
      useSimulatorStore.getState().compileBoardProgram(boardId, hex);
    },
    run(line: string, budget = 8_000_000) {
      const first = nextFrame;
      useSimulatorStore.getState().startBoard(boardId);
      for (let id = first; id < nextFrame; id++) frames.delete(id);
      for (let i = 0; i < budget; i++) {
        sim.step();
        if ((i & 0x3ff) === 0 && out.includes(line)) break;
      }
      runFrames();
    },
  };
}

/** Pixels that differ from the picture every fixture draws, at an x shift. */
function expectedPicture(shift = 0): Set<number> {
  const s = new Set<number>();
  const add = (x: number, y: number) => {
    x += shift;
    if (x >= 0 && x < 128 && y >= 0 && y < 64) s.add(y * 128 + x);
  };
  for (let x = 0; x < 128; x++) {
    add(x, 0);
    add(x, 63);
  }
  for (let y = 0; y < 64; y++) {
    add(0, y);
    add(127, y);
  }
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) add(x, y);
  return s;
}
function wrongPixels(el: { imageData: Pixels }, expected: Set<number>): number {
  let wrong = 0;
  for (let i = 0; i < 128 * 64; i++) {
    const on = el.imageData.data[i * 4] !== 0;
    if (on !== expected.has(i)) wrong++;
  }
  return wrong;
}

describe('SH1106 on an Uno, real firmware', () => {
  it('U8g2 SH1106_128X64_NONAME: the frame and the box land on the glass pixel for pixel', () => {
    const r = rig({ wired: true });
    r.load(U8G2_HEX);
    r.run('DONE');
    expect(r.out()).toContain('READY');
    expect(litCount(r.el)).toBe(780);
    expect(wrongPixels(r.el, expectedPicture())).toBe(0);
    // The four corners: the frame is only whole when the 2-column offset is right.
    expect([lit(r.el, 0, 0), lit(r.el, 127, 0), lit(r.el, 0, 63), lit(r.el, 127, 63)]).toEqual([true, true, true, true]);
    expect(diagnostics).toEqual([]);
  });

  it('Adafruit_SH1106G: begin(0x3C) finds the panel and the frame and the box land on the glass pixel for pixel', () => {
    const r = rig({ wired: true });
    r.load(ADAFRUIT_HEX);
    r.run('DONE');
    expect(r.out()).toContain('BEGIN:1');
    expect(litCount(r.el)).toBe(780);
    expect(wrongPixels(r.el, expectedPicture())).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});

describe('SH1106 negative control', () => {
  it('a panel strapped to 0x3D: begin(0x3C) gets a NAK and the glass stays dark', () => {
    const r = rig({ wired: true, properties: { i2cAddress: '0x3d' } });
    r.load(ADAFRUIT_HEX);
    r.run('DONE');
    expect(r.out()).toContain('BEGIN:0');
    expect(litCount(r.el)).toBe(0);
  });

  it('the pixel check has teeth: the right picture shifted by the 2 column offset is not the right picture', () => {
    const r = rig({ wired: true });
    r.load(ADAFRUIT_HEX);
    r.run('DONE');
    expect(wrongPixels(r.el, expectedPicture(2))).toBeGreaterThan(100);
    expect(wrongPixels(r.el, expectedPicture(0))).toBe(0);
  });
});

describe('SH1106 unwired', () => {
  it('SDA and SCL on nothing: on no wire, nothing drawn, no diagnostic', () => {
    const r = rig({ wired: false });
    r.load(ADAFRUIT_HEX);
    r.run('DONE');
    expect(r.out()).toContain('BEGIN:0');
    expect(litCount(r.el)).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});

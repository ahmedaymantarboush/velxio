/**
 * The OV2640 part under firmware that was compiled, not imitated: a real
 * sketch on avr8js (fixtures/avr-ov2640-sccb) does the SCCB bring-up a camera
 * driver does (bank select, PID/VER/MID, read-only ID, bank-local registers,
 * COM7 soft reset) against the part attached the way the canvas attaches it.
 *
 * Three cases the part must hold:
 *   1. real firmware fixture: wired, the sketch reads the datasheet ID
 *      (PIDH 0x26, PIDL 0x42 on shipping modules, MIDH 0x7F, MIDL 0xA2);
 *   2. negative control: the same firmware against a part set to the other
 *      datasheet revision prints the other PIDL, so the test can fail;
 *   3. unwired: SIOD/SIOC wired to nothing, the camera does not answer and
 *      the sketch reports NO_CAMERA.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AVRSimulator } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/Ov2640Part';
import { busRegistry } from '../simulation/buses';
import type { NetResolver, PinRef, ResolvedPin } from '../simulation/buses/types';

/**
 * The shared bench names a part's bus pins SDA/SCL; this module's pins are
 * SIOD/SIOC (the names on the board), so the circuit is described here.
 */
class Circuit implements NetResolver {
  nets = new Map<string, ResolvedPin[]>();
  resolve(ref: PinRef): ResolvedPin {
    if (ref.kind === 'board') return { kind: 'board', boardId: ref.boardId, pin: ref.pin };
    return this.nets.get(`${ref.componentId}:${ref.pinName}`)?.[0] ?? { kind: 'floating' };
  }
  resolveAll(ref: PinRef): ResolvedPin[] {
    if (ref.kind === 'board') return [{ kind: 'board', boardId: ref.boardId, pin: ref.pin }];
    return this.nets.get(`${ref.componentId}:${ref.pinName}`) ?? [];
  }
  boardKind(): string | undefined {
    return 'arduino-uno';
  }
  boards(): string[] {
    return [UNO];
  }
}


const HEX = readFileSync(
  fileURLToPath(new URL('./fixtures/avr-ov2640-sccb/avr-ov2640-sccb.ino.hex', import.meta.url)),
  'utf-8',
);
const UNO = 'uno';
const CYCLES_PER_MS = 16_000;
const PART = 'cam';
const circuit = new Circuit();

function run(opts: { wired: boolean; props?: Record<string, unknown> }): Map<string, string> {
  const sim = new AVRSimulator(new PinManager(), 'uno');
  sim.loadHex(HEX);
  let out = '';
  sim.onSerialData = (ch: string) => {
    out += ch;
  };
  circuit.nets.clear();
  busRegistry.setResolver(circuit);
  busRegistry.bindBoard(UNO, sim);
  if (opts.wired) {
    circuit.nets.set(`${PART}:SIOD`, [{ kind: 'board', boardId: UNO, pin: 18 }]);
    circuit.nets.set(`${PART}:SIOC`, [{ kind: 'board', boardId: UNO, pin: 19 }]);
  }
  busRegistry.netlistChanged();
  const el = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, ...(opts.props ?? {}) };
  const off = PartSimulationRegistry.get('ov2640')!.attachEvents!(
    el as unknown as HTMLElement,
    sim as never,
    () => null,
    PART,
  );
  const cpu = sim as unknown as { cpu: { cycles: number } };
  const limit = cpu.cpu.cycles + 4000 * CYCLES_PER_MS;
  while (!/(DONE|NO_CAMERA)\r?\n/.test(out) && cpu.cpu.cycles < limit) {
    for (let i = 0; i < 20_000; i++) sim.step();
  }
  (off as unknown as (() => void) | undefined)?.();
  const kv = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) kv.set(m[1], m[2]);
    else if (line.trim()) kv.set(line.trim(), '');
  }
  return kv;
}

afterEach(() => {
  circuit.nets.clear();
  busRegistry.unbindBoard(UNO);
  busRegistry.netlistChanged();
});

describe('OV2640 on an Arduino Uno, SCCB bring-up compiled', () => {
  it('real firmware: reads the datasheet ID and keeps the two banks apart', () => {
    const r = run({ wired: true });
    expect(r.has('NO_CAMERA')).toBe(false);
    expect(r.get('PIDH')).toBe('26');
    expect(r.get('PIDL')).toBe('42');
    expect(r.get('MIDH')).toBe('7F');
    expect(r.get('MIDL')).toBe('A2');
    // PIDH is read-only
    expect(r.get('PIDH_AFTER_WRITE')).toBe('26');
    // sensor bank CLKRC: default 00 (datasheet Table 13), write sticks
    expect(r.get('CLKRC_DEFAULT')).toBe('00');
    expect(r.get('CLKRC_SET')).toBe('05');
    // DSP bank register 0x11 is not CLKRC; ZMOW default 0x58 (Table 12)
    expect(r.get('DSP_REG11')).toBe('00');
    expect(r.get('ZMOW_DEFAULT')).toBe('58');
    expect(r.get('ZMOW_SET')).toBe('50');
    expect(r.get('CLKRC_STILL')).toBe('05');
    // COM7 SRST: bit self-clears, all registers back to defaults
    expect(r.get('COM7_AFTER_SRST')).toBe('00');
    expect(r.get('CLKRC_AFTER_SRST')).toBe('00');
    expect(r.get('ZMOW_AFTER_SRST')).toBe('58');
    expect(r.has('DONE')).toBe(true);
  }, 120_000);

  it('negative control: the other datasheet revision changes what the firmware prints', () => {
    const r = run({ wired: true, props: { revision: '0x41' } });
    expect(r.get('PIDH')).toBe('26');
    expect(r.get('PIDL')).toBe('41');
    expect(r.get('PIDL')).not.toBe('42');
  }, 120_000);

  it('unwired: SIOD/SIOC on nothing, the camera does not answer', () => {
    const r = run({ wired: false });
    expect(r.has('NO_CAMERA')).toBe(true);
    expect(r.has('PIDH')).toBe(false);
  }, 120_000);
});

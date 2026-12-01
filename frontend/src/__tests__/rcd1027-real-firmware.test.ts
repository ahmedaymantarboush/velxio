/**
 * RCD1027 coin motor under firmware that was compiled, not imitated.
 *
 * fixtures/avr-rcd1027-duty-sweep is an Arduino sketch (arduino-cli 1.6.0,
 * arduino:avr 1.8.8, Uno) that holds analogWrite(9, d) for d = 0, 64, 128,
 * 191, 255 for 600 ms each and prints "STEP n" as it moves on. It runs on
 * avr8js; pin 9 is the gate of an IRF540 whose drain is the motor's minus
 * leg, the wiring every 1027 tutorial uses. What is read here is what the
 * canvas shows: the rpm and vibration attributes the part puts on its
 * element.
 *
 *   1. through the analog engine (ngspice solve of the circuit the pad
 *      drives), the readout rises with the duty the firmware sets, is
 *      stopped at 0 %, and at each step sits on the duty-weighted mean of
 *      the speeds 5 V and 0 V settle the shaft to;
 *   2. with the engine off and the motor on the pin, the part reads the
 *      pin's duty and shows the model's steady-state curve.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { AVRSimulator } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/Rcd1027MotorPart';
import { useElectricalStore } from '../store/useElectricalStore';
import {
  CircuitSimulationService,
  type ElectricalSnapshot,
  type MixedModeSchedulerPort,
  type SimulatorStorePort,
} from '../simulation/spice/CircuitSimulationService';
import {
  getMixedModeScheduler,
  __resetMixedModeScheduler,
  __setSchedulerSolverFactoryForTests,
} from '../simulation/spice/MixedModeScheduler';
import { NgSpiceNodeAdapter } from '../simulation/spice/adapters/NgSpiceNodeAdapter';
import type { PinSourceState } from '../simulation/spice/types';
import {
  RCD1027_METADATA_ID,
  rcd1027Rpm,
  rcd1027SteadySpeed,
  rcd1027VibrationG,
} from '../simulation/spice/models/rcd1027Motor';

const HEX = readFileSync(
  fileURLToPath(
    new URL('./fixtures/avr-rcd1027-duty-sweep/avr-rcd1027-duty-sweep.ino.hex', import.meta.url),
  ),
  'utf-8',
);
/** The sketch's DUTY[] table. */
const WRITES = [0, 64, 128, 191, 255];
const UNO = 'arduino-uno';
const MOTOR = 'm1';
const CYCLES_PER_MS = 16_000;

class FakeElement {
  private attrs = new Map<string, string>();
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {}
  get rpm() { return Number(this.attrs.get('rpm')); }
  get g() { return Number(this.attrs.get('vibration')); }
}

/** Run the sketch to each "STEP n" line and hand the live sim to `at`. */
async function sweep(
  at: (step: number, sim: AVRSimulator, pm: PinManager) => Promise<void>,
): Promise<string> {
  const pm = new PinManager();
  const sim = new AVRSimulator(pm, 'uno');
  sim.loadHex(HEX);
  let out = '';
  sim.onSerialData = (c: string) => { out += c; };
  const cpu = (sim as unknown as { cpu: { cycles: number } }).cpu;
  const poll = () => (sim as unknown as { pollPwmRegisters(): void }).pollPwmRegisters();
  for (let n = 0; n < WRITES.length; n++) {
    const limit = cpu.cycles + 700 * CYCLES_PER_MS;
    while (!out.includes(`STEP ${n}\r\n`) && cpu.cycles < limit) {
      sim.step();
      if ((cpu.cycles & 0x3ff) === 0) poll();
    }
    expect(out).toContain(`STEP ${n}`);
    const settle = cpu.cycles + 30 * CYCLES_PER_MS; // a few PWM periods
    while (cpu.cycles < settle) sim.step();
    poll();
    await at(n, sim, pm);
  }
  sim.stop();
  return out;
}

const services: CircuitSimulationService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  __resetMixedModeScheduler();
  useElectricalStore.getState().reset();
});

const w = (id: string, a: [string, string], b: [string, string]) => ({
  id,
  start: { componentId: a[0], pinName: a[1] },
  end: { componentId: b[0], pinName: b[1] },
});

/** What the pad does: analogWrite(0) and (255) are plain levels on a real core. */
function pad(duty: number): PinSourceState {
  if (duty <= 0) return { type: 'digital', v: 0 };
  if (duty >= 1) return { type: 'digital', v: 5 };
  return { type: 'pwm', duty };
}

describe('RCD1027 under compiled Arduino firmware (avr8js)', () => {
  it('the readout follows the duty the sketch sets, through the analog solve', { timeout: 120_000 }, async () => {
    const canvas = {
      components: [
        { id: 'q1', metadataId: 'mosfet-irf540', properties: {} },
        { id: MOTOR, metadataId: RCD1027_METADATA_ID, properties: {} },
      ],
      wires: [
        w('w1', [UNO, '5V'], [MOTOR, '+']),
        w('w2', ['q1', 'S'], [UNO, 'GND']),
        w('w3', ['q1', 'G'], [UNO, '9']),
        w('w4', [MOTOR, '-'], ['q1', 'D']),
      ],
    };
    __setSchedulerSolverFactoryForTests(() => new NgSpiceNodeAdapter());
    let pins: Record<string, PinSourceState> = { '9': pad(0) };
    const simStore: SimulatorStorePort = {
      getState: () => ({ ...canvas, boards: [{ id: UNO, boardKind: UNO, running: true }] }) as never,
      subscribe: () => () => {},
    };
    const svc = new CircuitSimulationService(
      simStore,
      { publish: (s: ElectricalSnapshot) => useElectricalStore.getState().setSolveResult(s) },
      getMixedModeScheduler() as unknown as MixedModeSchedulerPort,
      { collectBoardPinStates: () => pins },
    );
    services.push(svc);

    const el = new FakeElement();
    const cleanup = PartSimulationRegistry.get(RCD1027_METADATA_ID)!.attachEvents!(
      el as unknown as HTMLElement,
      {} as never,
      () => 9,
      MOTOR,
    );

    const duties: number[] = [];
    const rpm: number[] = [];
    const g: number[] = [];
    await sweep(async (_n, _sim, pm) => {
      // analogWrite(255) leaves the timer: the pin is a plain HIGH level.
      const d = pm.getPwmValue(9) > 0 ? pm.getPwmValue(9) : pm.getPinState(9) ? 1 : 0;
      duties.push(d);
      pins = { '9': pad(d) };
      await svc.tick();
      rpm.push(el.rpm);
      g.push(el.g);
    });
    if (typeof cleanup === 'function') cleanup();

    // The firmware's own register values: 0 and 255 are levels, the rest are
    // OCR1A / 255 off the real Timer1.
    expect(duties[0]).toBe(0);
    expect(duties[4]).toBe(1);
    for (let i = 1; i < 4; i++) expect(duties[i]).toBeCloseTo(WRITES[i] / 255, 2);

    // Readout: stopped at 0 %, rising with each step.
    expect(rpm[0]).toBeLessThan(30);
    expect(g[0]).toBeLessThan(0.01);
    for (let i = 1; i < 5; i++) {
      expect(rpm[i]).toBeGreaterThan(rpm[i - 1]);
      expect(g[i]).toBeGreaterThan(g[i - 1]);
    }
    // Full drive: the back-EMF-limited speed, not a stall.
    expect(rpm[4]).toBeGreaterThan(17_000);
    expect(rpm[4]).toBeLessThan(20_500);
    // Mid steps sit at the duty-weighted mean of 5 V and 0 V speeds (the
    // shaft cannot follow a 2 ms PWM period), within a few percent.
    const full = rcd1027Rpm(rcd1027SteadySpeed(5));
    for (const i of [1, 2, 3]) {
      const expected = duties[i] * full;
      expect(rpm[i]).toBeGreaterThan(expected * 0.9);
      expect(rpm[i]).toBeLessThan(expected * 1.1);
      // G follows the readout's own rpm through the model's law.
      expect(g[i]).toBeCloseTo(rcd1027VibrationG((rpm[i] * 2 * Math.PI) / 60), 0);
    }
  });

  it('with the engine off and the motor on the pin, the readout follows the pin duty', { timeout: 60_000 }, async () => {
    useElectricalStore.getState().reset();
    const el = new FakeElement();
    const rpm: number[] = [];
    await sweep(async (_n, sim, pm) => {
      const cleanup = PartSimulationRegistry.get(RCD1027_METADATA_ID)!.attachEvents!(
        el as unknown as HTMLElement,
        sim as never,
        () => 9,
        MOTOR,
        () => ({
          getCurrentState: () => (pm.getPinState(9) ? 'HIGH' : 'LOW'),
          getCurrentVoltage: () => 5,
          onChange: () => () => {},
        }) as never,
      );
      rpm.push(el.rpm);
      if (typeof cleanup === 'function') cleanup();
    });
    expect(rpm[0]).toBeLessThan(30);
    for (let i = 1; i < 5; i++) expect(rpm[i]).toBeGreaterThan(rpm[i - 1]);
    expect(rpm[4]).toBeGreaterThan(17_000);
  });
});

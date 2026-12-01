/**
 * RCD1027 coin vibration motor (velxio-rcd1027): the part as a load in the
 * analog solve.
 *
 * A brushed DC machine with an eccentric mass, and the rows below are what a
 * bench shows that a resistor cannot:
 *
 *   1. the real-firmware row: a sketch built by the production toolchain
 *      (avr-pwm-fast-phase.ino, analogWrite(9, 64)) drives the motor through
 *      an IRF540, and the shaft runs at the duty-weighted mean of the speeds
 *      5 V and 0 V settle it to, with the vibration force that speed gives;
 *   2. full drive: the shaft reaches the speed its back-EMF allows and the
 *      winding draws its running current, not its stall current;
 *   3. coast-down: switch the drive away and the shaft keeps generating EMF
 *      for about a fifth of a second while its inertia spends itself;
 *   4. switch-off kick: with nothing across the winding, breaking its current
 *      spikes the drain tens of volts above the supply;
 *   5. the negative control: the same rig with the back-EMF taken out of the
 *      model holds its stall current at full speed, which is what proves rows
 *      2 and 3 have teeth;
 *   6. unwired: a leg on nothing puts the part on no net, with no cards.
 *
 * Datasheet anchors are in simulation/spice/models/rcd1027Motor.ts: rated
 * 3.0 V, 27 ohm, 11,000 rpm, 74.9 mA (Seeed 1027_Spec.pdf, NFP-C1027).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { AVRSimulator } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';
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
import { buildNetlist } from '../simulation/spice/NetlistBuilder';
import { buildInputFromStore } from '../simulation/spice/storeAdapter';
import { registerSpiceMapper } from '../simulation/spice/componentToSpice';
import { interpolateAt } from '../simulation/spice/waveformStats';
import type { PinSourceState } from '../simulation/spice/types';
import {
  RCD1027_KT,
  RCD1027_METADATA_ID,
  RCD1027_WINDING_OHMS,
  rcd1027Mapper,
  rcd1027Rpm,
  rcd1027SenseKey,
  rcd1027SteadySpeed,
  rcd1027VibrationG,
} from '../simulation/spice/models/rcd1027Motor';
// Registers the part's cards and its settle time exactly as the app does.
import '../simulation/parts/Rcd1027MotorPart';

/** The compiled sketch the repo already ships: analogWrite(9, 64) among others. */
const HEX = readFileSync(
  fileURLToPath(new URL('./fixtures/avr-pwm-fast-phase/avr-pwm-fast-phase.ino.hex', import.meta.url)),
  'utf-8',
);

/** The duty that sketch leaves on a pin, read off the real AVR core. */
function firmwareDuty(pin: number): number {
  const pm = new PinManager();
  const sim = new AVRSimulator(pm, 'uno');
  sim.loadHex(HEX);
  const cpu = (sim as unknown as { cpu: { cycles: number } }).cpu;
  while (cpu.cycles < 2 * 16_000) sim.step();
  (sim as unknown as { pollPwmRegisters(): void }).pollPwmRegisters();
  const duty = pm.getPwmValue(pin);
  sim.stop();
  return duty;
}

type Wire = {
  id: string;
  start: { componentId: string; pinName: string };
  end: { componentId: string; pinName: string };
};
const w = (id: string, a: [string, string], b: [string, string]): Wire => ({
  id,
  start: { componentId: a[0], pinName: a[1] },
  end: { componentId: b[0], pinName: b[1] },
});
const UNO = 'arduino-uno';
const MOTOR = 'm1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 5 V -> the motor -> an IRF540's drain, its source on GND, its gate on pin 9:
 * the wiring every 1027 tutorial uses, with a MOSFET because the motor wants
 * more current than a pin may give.
 */
function rig(opts: { minusUnwired?: boolean; partId?: string } = {}) {
  const partId = opts.partId ?? RCD1027_METADATA_ID;
  const wires: Wire[] = [
    w('w1', [UNO, '5V'], [MOTOR, '+']),
    w('w2', ['q1', 'S'], [UNO, 'GND']),
    w('w3', ['q1', 'G'], [UNO, '9']),
  ];
  if (!opts.minusUnwired) wires.push(w('w4', [MOTOR, '-'], ['q1', 'D']));
  return {
    components: [
      { id: 'q1', metadataId: 'mosfet-irf540', properties: {} },
      { id: MOTOR, metadataId: partId, properties: {} },
    ],
    wires,
  };
}

const services: CircuitSimulationService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  __resetMixedModeScheduler();
});

function service(canvas: ReturnType<typeof rig>, initial: Record<string, PinSourceState>) {
  __setSchedulerSolverFactoryForTests(() => new NgSpiceNodeAdapter());
  let pins = initial;
  const published: ElectricalSnapshot[] = [];
  const simStore: SimulatorStorePort = {
    getState: () => ({ ...canvas, boards: [{ id: UNO, boardKind: UNO, running: true }] }),
    subscribe: () => () => {},
  };
  const svc = new CircuitSimulationService(
    simStore,
    { publish: (s) => published.push(s) },
    getMixedModeScheduler() as unknown as MixedModeSchedulerPort,
    { collectBoardPinStates: () => pins },
  );
  services.push(svc);
  return {
    svc,
    published,
    setPins: (next: Record<string, PinSourceState>) => {
      pins = next;
    },
  };
}

function deck(canvas: ReturnType<typeof rig>, pin9: PinSourceState) {
  return buildInputFromStore({
    components: canvas.components,
    wires: canvas.wires as never,
    boards: [{ id: UNO, boardKind: UNO, pinStates: { '9': pin9 } }],
  });
}

/**
 * The shaft speed a solve holds, in rad/s, from what the netlist reports back:
 * the volts across the winding and the current through it. A settled state has
 * no dI/dt, so omega = (V - I R) / Ke is the machine's own equation. (The
 * part's internal shaft node is not in the netlist builder's net list, so the
 * part reads the same way.)
 */
function omegaOf(
  nodes: Record<string, number>,
  currents: Record<string, number>,
  pinNets: Map<string, string>,
  id = MOTOR,
): number | null {
  const plus = pinNets.get(`${id}:+`);
  const minus = pinNets.get(`${id}:-`);
  const i = currents[rcd1027SenseKey(id)];
  if (!plus || !minus || !Number.isFinite(i)) return null;
  const volts = (nodes[plus] ?? 0) - (nodes[minus] ?? 0);
  return (volts - (i as number) * RCD1027_WINDING_OHMS) / RCD1027_KT;
}

/** The duty-weighted mean shaft speed over a snapshot's window, in rad/s. */
function windowOmega(snap: ElectricalSnapshot, id = MOTOR): number | null {
  const states = snap.window?.states;
  if (!states || states.length < 2) return null;
  let seen = false;
  let mean = 0;
  for (const st of states) {
    const omega = omegaOf(st.nodeVoltages, st.branchCurrents, snap.pinNetMap, id);
    if (omega === null) continue;
    seen = true;
    mean += st.weight * omega;
  }
  return seen ? mean : null;
}

describe('RCD1027 coin vibration motor: a machine in the analog solve', () => {
  it('the real firmware sets the speed: analogWrite(9, 64) runs it at the duty-weighted mean of 5 V and 0 V', { timeout: 60_000 }, async () => {
    const duty = firmwareDuty(9);
    expect(duty).toBeCloseTo(64 / 255, 6); // the sketch's own analogWrite(9, 64)

    const canvas = rig();
    const { svc, published } = service(canvas, { '9': { type: 'pwm', duty } });
    await svc.tick();
    const snap = published.at(-1)!;

    // The part's C and L do not make the pad's network reactive: the PWM pad
    // stays a static pad and the solve publishes the states it goes through.
    expect(buildNetlist(deck(canvas, { type: 'pwm', duty })).staticPads.has('v_arduino_uno_9')).toBe(true);
    const mean = windowOmega(snap);
    expect(mean).not.toBeNull();

    // 5 V for 64 of 255 ticks, 0 V for the rest: about 4,700 rpm, and the
    // force that speed gives (a quarter of full speed is a sixteenth of the
    // force of 5 V, a bit under a fifth of the rated 1 G).
    expect(rcd1027Rpm(mean!)).toBeGreaterThan(4_000);
    expect(rcd1027Rpm(mean!)).toBeLessThan(5_400);
    const g = rcd1027VibrationG(mean!);
    expect(g).toBeGreaterThan(0.1);
    expect(g).toBeLessThan(0.3);
  });

  it('at full drive the back-EMF limits the current: it runs, it does not stall', { timeout: 60_000 }, async () => {
    const canvas = rig();
    const { svc, published } = service(canvas, { '9': { type: 'digital', v: 5 } });
    await svc.tick();
    const snap = published.at(-1)!;

    const omega = omegaOf(snap.nodeVoltages, snap.branchCurrents, snap.pinNetMap);
    expect(omega).not.toBeNull();
    expect(rcd1027Rpm(omega!)).toBeGreaterThan(17_000);
    expect(rcd1027Rpm(omega!)).toBeLessThan(20_500);

    // 5 V / 27 ohm is 185 mA of stall current; the running current is what is
    // left once the shaft's back-EMF stands against the supply.
    const current = Math.abs(snap.branchCurrents[rcd1027SenseKey(MOTOR)] ?? 0);
    expect(current).toBeLessThan(0.15);
    expect(current).toBeGreaterThan(0.09);
    expect(rcd1027VibrationG(omega!)).toBeGreaterThan(2);
  });

  it('switched off, it coasts: the winding keeps generating EMF while the shaft spends itself', { timeout: 60_000 }, async () => {
    const canvas = rig();
    const { svc, published, setPins } = service(canvas, { '9': { type: 'digital', v: 5 } });
    await svc.tick();

    setPins({ '9': { type: 'digital', v: 0 } });
    await svc.handleMcuEdge(UNO, '9', false, 0, null);
    await sleep(150);
    const off = published.at(-1)!;
    const step = off.stepWaveforms;
    expect(step).toBeDefined();
    // With the MOSFET off the drain floats at the winding's back-EMF below
    // the 5 V rail: 5 - EMF. It starts a volt and a half below the rail (the
    // shaft still turning at its running speed) and climbs to the rail as the
    // shaft stops, a couple of hundred milliseconds later.
    const drain = step!.nodes.get('n0');
    expect(drain).toBeDefined();
    const emfAt = (t: number) => 5 - interpolateAt(step!.time, drain!, t);
    expect(emfAt(0.002)).toBeGreaterThan(1.2);
    expect(emfAt(0.01)).toBeGreaterThan(1);
    expect(emfAt(0.3)).toBeLessThan(0.1);
    // And it did not stop dead: 10 ms after the switch it is still turning at
    // thousands of rpm.
    expect(rcd1027Rpm(emfAt(0.01) / RCD1027_KT)).toBeGreaterThan(2_000);
    expect(Math.abs(off.branchCurrents[rcd1027SenseKey(MOTOR)] ?? 0)).toBeLessThan(0.001);
  });

  it('switch-off kick: with nothing across the winding, breaking its current spikes the drain above the supply', { timeout: 60_000 }, async () => {
    const canvas = rig();
    const { svc, published, setPins } = service(canvas, { '9': { type: 'digital', v: 5 } });
    await svc.tick();
    setPins({ '9': { type: 'digital', v: 0 } });
    await svc.handleMcuEdge(UNO, '9', false, 0, null);
    await sleep(150);
    const off = published.at(-1)!;
    const drain = off.stepWaveforms?.nodes.get('n0');
    expect(drain).toBeDefined();
    let peak = 0;
    for (const v of drain!) if (Math.abs(v) > Math.abs(peak)) peak = v;
    // The winding is 40 uH holding 120 mA: a real motor kicks its driver's
    // drain tens of volts above a 5 V supply, which is what a flyback diode
    // is for.
    expect(peak).toBeGreaterThan(20);
  });

  it('negative control: with the back-EMF taken out, the winding holds its stall current at full drive', { timeout: 60_000 }, async () => {
    // The same machine without its B_bemf card: the "R + L is good enough"
    // model the part exists to replace.
    const noBemf = `${RCD1027_METADATA_ID}-no-bemf`;
    registerSpiceMapper(noBemf, (comp, netLookup) => {
      const emission = rcd1027Mapper(comp, netLookup, { vcc: 5 });
      const minus = netLookup('-');
      if (!emission || !minus) return null;
      const id = String(comp.id).replace(/[^A-Za-z0-9_]/g, '_');
      // The back-EMF becomes a plain short: the winding is then only its R
      // and L, and nothing stands against the supply.
      return {
        ...emission,
        cards: emission.cards
          .filter((c) => !c.includes('_bemf'))
          .concat([`V_${id}_b0 ${id}_c ${minus} DC 0`]),
      };
    });

    const canvas = rig({ partId: noBemf });
    const { svc, published } = service(canvas, { '9': { type: 'digital', v: 5 } });
    await svc.tick();
    const snap = published.at(-1)!;
    const current = Math.abs(snap.branchCurrents[rcd1027SenseKey(MOTOR)] ?? 0);
    // No back-EMF: 5 V across 27 ohm for ever, so the model reports a motor
    // that never runs up.
    expect(current).toBeGreaterThan(0.15);
    expect(rcd1027Rpm(omegaOf(snap.nodeVoltages, snap.branchCurrents, snap.pinNetMap) ?? 0)).toBeLessThan(
      1_000,
    );
  });

  it('unwired: a leg on nothing puts the part on no net, with no cards', () => {
    const canvas = rig({ minusUnwired: true });
    const netlist = buildNetlist(deck(canvas, { type: 'digital', v: 5 })).netlist;
    expect(netlist).not.toContain(`${MOTOR}_sense`);
    expect(netlist).not.toContain(`${MOTOR}_shaft`);
    // The rail cards are still built: only the motor left the solve.
    expect(netlist).toContain('V_VCC_RAIL');
  });

  it('the model is the 1027 sheet: 3 V is 11,000 rpm at about 75 mA and 1 G', () => {
    const omega = rcd1027SteadySpeed(3.0);
    expect(rcd1027Rpm(omega)).toBeGreaterThan(10_500);
    expect(rcd1027Rpm(omega)).toBeLessThan(11_500);
    const current = (3.0 - RCD1027_KT * omega) / RCD1027_WINDING_OHMS;
    expect(current).toBeGreaterThan(0.065);
    expect(current).toBeLessThan(0.085);
    expect(rcd1027VibrationG(omega)).toBeGreaterThan(0.9);
    expect(rcd1027VibrationG(omega)).toBeLessThan(1.1);
    // The vibration rises with the square of speed: half the speed, a
    // quarter of the force.
    expect(rcd1027VibrationG(omega / 2)).toBeCloseTo(rcd1027VibrationG(omega) / 4, 6);
  });
});

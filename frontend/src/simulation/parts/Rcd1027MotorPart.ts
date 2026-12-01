/**
 * Rcd1027MotorPart.ts — the RCD1027 coin vibration motor on the canvas.
 *
 * Three jobs, in the order they matter:
 *
 *  1. It makes the motor a real load in the analog solve. The netlist cards
 *     live in simulation/spice/models/rcd1027Motor.ts; this module registers
 *     them (registerSpiceMapper) and registers how long the part takes to
 *     settle (registerPartSettleTime), so a deck the motor is on is solved as
 *     the step a motor really takes when its supply changes rather than as an
 *     operating point at each pad state (velxio/velxio-prod#164).
 *
 *  2. It shows what the shaft is doing. The shaft's speed is the solve's own
 *     state: the model gives the rotor a node whose volts are rad/s, and the
 *     part reads it back after every publish and puts the rpm and the
 *     vibration force (G, on a 100 g jig) on the element.
 *
 *  3. With the analog engine off it still works. A motor wired straight to a
 *     board pin is read from the pin's level or PWM duty and the model's
 *     steady-state curve, which is what the part shows before the first
 *     solve and on a canvas with electrical simulation disabled. Behind a
 *     transistor there is nothing to read, and the part honestly shows a
 *     stopped motor until the engine solves it.
 */
import { PartSimulationRegistry } from './PartSimulationRegistry';
import { useElectricalStore } from '../../store/useElectricalStore';
import {
  RCD1027_METADATA_ID,
  rcd1027Mapper,
  rcd1027Rpm,
  rcd1027SenseKey,
  rcd1027SettleS,
  rcd1027ShaftNode,
  rcd1027SteadySpeed,
  rcd1027VibrationG,
  RCD1027_KT,
  RCD1027_WINDING_OHMS,
} from '../spice/models/rcd1027Motor';
import { registerPartSettleTime, registerSpiceMapper } from '../spice/componentToSpice';

// The part is a load in the analog solve: its cards, and how long it takes to
// settle. Registered here (not in the shared MAPPERS table) so the part is one
// new file plus one line in parts/index.ts.
registerSpiceMapper(RCD1027_METADATA_ID, rcd1027Mapper);
registerPartSettleTime(RCD1027_METADATA_ID, rcd1027SettleS);

/** The board's logic level, when the engine has not solved anything yet. */
const LOGIC_VOLTS = 5;

/**
 * The shaft speed the latest solve holds, in rad/s, or null when it has none.
 *
 * The model's shaft node is the state (its volts are rad/s). When a snapshot
 * carries a step capture (a press on an RC, velxio/velxio-prod#107) the scalar
 * fields are already that moment of the step, so reading them is reading the
 * shaft as it is. If the shaft node is missing — an older deck, a solve that
 * dropped it — the terminal voltage and the winding current give the same
 * number at a steady state: omega = (V - I R) / Ke.
 */
function solvedOmega(componentId: string): number | null {
  const st = useElectricalStore.getState();
  const nodes = st?.nodeVoltages;
  if (!nodes) return null;

  // A window is the last few tens of milliseconds as the pad states the
  // circuit went through, each with its share (a PWM pad on a motor is its
  // HIGH and LOW states). The shaft cannot follow a 1 ms period: it turns at
  // the duty-weighted mean of what the two levels settle it to, which is the
  // mean of the window's speeds.
  const window = st.window;
  if (window && window.states.length > 1) {
    let seen = false;
    let mean = 0;
    for (const state of window.states) {
      const w = stateOmega(state.nodeVoltages, state.branchCurrents, st.pinNetMap, componentId);
      if (w === null) continue;
      seen = true;
      mean += state.weight * w;
    }
    if (seen) return mean;
  }

  const shaft = shaftVolts(nodes, componentId);
  if (shaft !== null) return shaft;
  return stateOmega(nodes, st.branchCurrents, st.pinNetMap, componentId);
}

/** The shaft node of one solve, in rad/s, when the solve asked for it. */
function shaftVolts(nodes: Record<string, number> | undefined, componentId: string): number | null {
  const v = nodes?.[rcd1027ShaftNode(componentId)];
  return Number.isFinite(v) ? (v as number) : null;
}

/**
 * The shaft speed one solve holds, in rad/s, from what the netlist reports
 * back: the volts across the winding and the current through it. A settled
 * state has no dI/dt, so omega = (V - I R) / Ke is the machine's own
 * equation; it is the same number the shaft node holds, and unlike the shaft
 * node it is on nets the solver always returns (the part's internal nodes are
 * not in the netlist builder's net list).
 */
function stateOmega(
  nodes: Record<string, number> | undefined,
  currents: Record<string, number> | undefined,
  pinNets: Map<string, string> | undefined,
  componentId: string,
): number | null {
  if (!nodes) return null;
  const plus = pinNets?.get(`${componentId}:+`);
  const minus = pinNets?.get(`${componentId}:-`);
  const current = currents?.[rcd1027SenseKey(componentId)];
  if (!plus || !minus || !Number.isFinite(current)) return null;
  const volts = (nodes[plus] ?? 0) - (nodes[minus] ?? 0);
  return (volts - (current as number) * RCD1027_WINDING_OHMS) / RCD1027_KT;
}

/** What the part draws, from a shaft speed in rad/s. */
function show(element: HTMLElement, omega: number): void {
  const rpm = rcd1027Rpm(Math.abs(omega));
  const g = rcd1027VibrationG(omega);
  const running = rpm >= 30;
  const put = (name: string, value: string) => {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  };
  put('rpm', rpm.toFixed(0));
  put('vibration', g.toFixed(2));
  if (running && !element.hasAttribute('running')) element.setAttribute('running', '');
  if (!running && element.hasAttribute('running')) element.removeAttribute('running');
}

PartSimulationRegistry.register(RCD1027_METADATA_ID, {
  attachEvents: (element, simulator, getArduinoPinHelper, componentId, getPinResolver) => {
    let stopped = false;
    const draw = (omega: number | null) => {
      if (stopped) return;
      if (omega === null) {
        // No solve for this part (engine off, or the deck has not run yet):
        // a motor on a board pin is read from the pin itself.
        const fallback = pinDrivenOmega();
        show(element, fallback ?? 0);
        return;
      }
      show(element, omega);
    };

    /** The steady speed a board pin would give the motor, if it drives one. */
    const pinDrivenOmega = (): number | null => {
      const pin = getArduinoPinHelper?.('+') ?? null;
      if (pin === null) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pm = (simulator as any)?.pinManager;
      const duty = typeof pm?.getPwmValue === 'function' ? Number(pm.getPwmValue(pin)) : NaN;
      const resolver = getPinResolver?.('+') ?? null;
      const level = resolver?.getCurrentState?.() === 'HIGH' ? 1 : 0;
      const high = resolver?.getCurrentVoltage?.() ?? LOGIC_VOLTS;
      // analogWrite(pin, 255) is a plain HIGH on a real core (the timer is
      // disconnected), so the pin's PWM value reads 0 while the pin is held
      // high: a duty of 0 says nothing, the level does.
      const share = Number.isFinite(duty) && duty > 0 ? duty : level;
      const volts = share * (high > 0 ? high : LOGIC_VOLTS);
      return rcd1027SteadySpeed(volts);
    };

    const unsubscribe = useElectricalStore.subscribe(() => draw(solvedOmega(componentId)));
    draw(solvedOmega(componentId));

    // A pin edge that the engine has not published yet still shows at once.
    const resolver = getPinResolver?.('+') ?? null;
    const offPin = resolver?.onChange?.(() => draw(solvedOmega(componentId))) ?? (() => {});

    return () => {
      stopped = true;
      unsubscribe();
      offPin();
      element.removeAttribute('running');
      element.removeAttribute('rpm');
      element.removeAttribute('vibration');
    };
  },
});

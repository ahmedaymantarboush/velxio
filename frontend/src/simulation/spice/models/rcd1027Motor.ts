/**
 * RCD1027 — 10 mm x 2.7 mm coin vibration motor (ERM, eccentric rotating mass).
 *
 * The motor is a real load in the analog solve, not a resistor standing in for
 * one: a winding (R in series with L) whose back-EMF follows the shaft, a shaft
 * with inertia, viscous damping and Coulomb friction, and a torque that the
 * winding current produces. That is what gives a coin motor the behaviour a
 * bench shows and a plain resistor cannot:
 *
 *   - start-up current: at rest there is no back-EMF, so the winding draws
 *     its stall current (3 V / 27 ohm = 111 mA) and falls to its running
 *     current (about 75 mA) as the shaft comes up to speed;
 *   - coast-down: switch the supply away and the shaft keeps turning while
 *     its inertia spends itself against friction, for about a tenth of a
 *     second, instead of stopping dead;
 *   - switch-off kick: the winding is an inductor holding the running
 *     current, so breaking the circuit makes it kick (and a flyback diode
 *     across the terminals is what clamps it);
 *   - vibration strength: the eccentric mass's force rises with the square of
 *     the shaft speed, so a motor at half voltage buzzes at a quarter of the
 *     force, and one driven by a PWM buzzes as its duty-weighted mean speed
 *     does (SpiceEmission.pwmStatic).
 *
 * DATASHEET (values the model is anchored to)
 *   The "1027" family is made by several houses; the two specifications this
 *   model uses are the generic 1027 sheet (Seeed Technology 1027_Spec.pdf) and
 *   Need For Power Electronics' NFP-C1027 sheet (3V-11K), which agree on the
 *   electrical points:
 *      rated voltage            3.0 V DC   (operating 1.5-3.7 V on the
 *                                          RCD1027 listing; 2.5-3.5 V in the
 *                                          generic sheet)
 *      rated speed              >= 10,000 rpm (NFP: 11,000 +/- 2,500 rpm)
 *      rated current            <= 80 mA    (Vybronics VC1027B001D: <= 90 mA)
 *      starting current         <= 120 mA   (NFP-C1027)
 *      terminal resistance      27 ohm +/- 15 % single posture, 52 ohm +/- 15 %
 *                               composed (NFP-C1027); 75 ohm max (generic 1027)
 *      starting voltage         <= 2.3 V DC
 *      vibration force          about 1.0 G at 3 V on a 100 g jig
 *      construction             flat coreless coil, precious-metal brush
 *   The model's own constants are derived from those points, and each is
 *   commented with its derivation. Where a datasheet gives no figure (winding
 *   inductance, rotor inertia) the value is an estimate from the part's
 *   construction, marked as such, and it is the one the model's time constants
 *   are set by.
 *
 * ELECTRICAL MACHINE, as the netlist states it
 *
 *     + o--[V_sense 0 V]--[R_w]--[L_w]--o----+        E_bemf = Ke * omega
 *                                          |        (B source, follows the
 *                                          |         shaft node)
 *                                         [E_bemf]
 *                                          |
 *     - o----------------------------------+
 *
 *   and the shaft is a node whose voltage IS the shaft speed in rad/s:
 *
 *     B_tq   0 shaft I = Kt * I(V_sense)      torque from the winding current
 *     C_j    shaft 0  J                       rotor inertia
 *     R_b    shaft 0  1/B                     viscous damping
 *     B_f    shaft 0  Tf * tanh(w / eps)      Coulomb friction, opposing
 *
 *   Kt and Ke are the same number in SI units (N m/A and V s/rad), which is
 *   what makes the shaft node's volts read as rad/s directly.
 */
import type { Mapper, SpiceEmission } from '../componentToSpice';

/** Catalog id of the part (scripts/component-overrides.json, _customComponents). */
export const RCD1027_METADATA_ID = 'rcd1027-motor';

// ── Datasheet-anchored constants ───────────────────────────────────────────

/**
 * Winding (terminal) resistance. NFP-C1027 gives 27 ohm +/- 15 % measured
 * across the terminals in one posture, and 3 V across 27 ohm is 111 mA, just
 * inside the sheet's 120 mA starting-current limit. (The generic 1027 sheet's
 * "75 ohm max" is a loose acceptance limit; at 75 ohm a 3 V motor could not
 * draw the 80 mA it is rated at.)
 */
export const RCD1027_WINDING_OHMS = 27;

/**
 * Winding inductance. Not in any 1027 sheet; estimated from a flat coreless
 * coil of this size (about 20-40 turns of fine wire, 10 mm across). It sets
 * the electrical time constant, L/R = 1.5 us, which is what the switch-off
 * kick and the PWM ripple ride on.
 */
export const RCD1027_WINDING_HENRIES = 40e-6;

/**
 * Torque constant (N m/A) and back-EMF constant (V s/rad), one number in SI.
 * Derived from the rated point: at 3.0 V the winding carries 74.9 mA and the
 * shaft turns 11,000 rpm (1,152 rad/s). E = 3.0 - 0.0749 * 27 = 0.978 V, so
 * Ke = 0.978 / 1152 = 8.49e-4. Kept at 8.46e-4, which lands the rated point
 * at 11,022 rpm and 74.9 mA.
 */
export const RCD1027_KT = 8.46e-4;

/**
 * Viscous damping (N m s/rad) and Coulomb friction (N m). The two are fitted
 * together to the rated point (3 V -> 11,000 rpm) and to the motor still
 * running at the bottom of its 1.5 V range (about 5,000 rpm there): the
 * torque available at the rated speed (Kt * I = 63 uN m) has to balance
 * B * omega + Tf. A 1027's bearings and brush drag are most of its loss; the
 * model's breakaway works out at about 0.3 V, well inside the sheet's 2.3 V
 * maximum starting voltage (a guarantee across units, not a typical value).
 */
export const RCD1027_DAMPING = 4.8e-8;
export const RCD1027_FRICTION = 8e-6;

/**
 * Rotor inertia (kg m^2). An estimate for a 10 mm coin motor's flat coil and
 * eccentric mass. It sets the mechanical time constant,
 * J R / (Kt Ke + B R) = 40 ms, and the coast-down from rated speed, about
 * 130 ms: a coin motor spins down over roughly a tenth of a second, which is
 * what the part's visual and the step capture show.
 */
export const RCD1027_INERTIA = 3e-9;

/**
 * How long the part takes to settle after its pads change, in seconds. The
 * mechanical time constant is 40 ms and a coast-down ends in about 130 ms;
 * 0.3 s covers a full start or stop with margin, so the deck the part is on
 * is solved as the step it really is (registerPartSettleTime).
 */
export const RCD1027_SETTLE_S = 0.3;

/** Rated voltage and speed the vibration figure is anchored to. */
export const RCD1027_RATED_VOLTS = 3.0;
export const RCD1027_RATED_RPM = 11_000;

/**
 * The eccentric mass's first moment, m_e * r (kg m). The part is rated at
 * about 1.0 G of vibration force at 3 V on a 100 g jig: the force is
 * m_e r omega^2, so m_e r = 0.1 kg * 9.80665 m/s^2 / 1152^2 = 7.39e-7.
 * Vibration therefore rises with the square of speed: half the speed is a
 * quarter of the force.
 */
export const RCD1027_ECC_ME_R = 7.39e-7;

/** The jig the G figure is quoted on (kg): 100 g, as the 1027 listings say. */
export const RCD1027_JIG_KG = 0.1;

/** Standard gravity (m/s^2), for the G figure. */
const G0 = 9.80665;

/** The friction term's smoothing width, rad/s: below this the shaft is
 *  between standing still and its breakaway, and tanh keeps the solve smooth
 *  where a hard sign() would make ngspice hunt. */
const FRICTION_EPS_RAD_S = 20;

// ── Names the part and the netlist share ───────────────────────────────────

/**
 * A netlist node name from a component id, the way the netlist builder writes
 * it (same rule as the custom-chip mapper). The part reads its own shaft node
 * back through this name.
 */
export function rcd1027Node(componentId: string, suffix: string): string {
  const base = String(componentId).replace(/[^A-Za-z0-9_]/g, '_');
  return suffix ? `${base}_${suffix}` : base;
}

/** The shaft node (volts = rad/s) of a part instance. ngspice lower-cases
 *  node names, and the store publishes them as the solver returns them. */
export function rcd1027ShaftNode(componentId: string): string {
  return rcd1027Node(componentId, 'shaft').toLowerCase();
}

/** The 0 V sense source's branch key in ElectricalSnapshot.branchCurrents. */
export function rcd1027SenseKey(componentId: string): string {
  return `v_${rcd1027Node(componentId, 'sense')}`.toLowerCase();
}

// ── The machine's steady state, for the part and for tests ─────────────────

/**
 * Shaft speed (rad/s) the motor settles at on a steady DC voltage, from the
 * same equations the netlist states: the winding current is what balances
 * friction and damping. Used by the part when the analog engine is off, and
 * by the tests to say what a voltage should do.
 */
export function rcd1027SteadySpeed(volts: number): number {
  if (!(volts > 0)) return 0;
  let lo = 0;
  let hi = volts / RCD1027_KT; // far past any real speed
  for (let i = 0; i < 200; i++) {
    const w = (lo + hi) / 2;
    const torque = RCD1027_KT * ((volts - RCD1027_KT * w) / RCD1027_WINDING_OHMS);
    const loss = RCD1027_DAMPING * w + RCD1027_FRICTION;
    if (torque > loss) lo = w;
    else hi = w;
  }
  return lo;
}

/** Winding current (A) at a steady voltage and shaft speed. */
export function rcd1027CurrentA(volts: number, omega: number): number {
  return (volts - RCD1027_KT * omega) / RCD1027_WINDING_OHMS;
}

/** Vibration force in G for a shaft speed (rad/s), on the 100 g jig. */
export function rcd1027VibrationG(omega: number): number {
  const w = Math.abs(omega);
  return (RCD1027_ECC_ME_R * w * w) / (RCD1027_JIG_KG * G0);
}

/** Shaft speed in rpm from rad/s. */
export function rcd1027Rpm(omega: number): number {
  return (omega * 60) / (2 * Math.PI);
}

// ── The netlist cards ──────────────────────────────────────────────────────

/**
 * The part's cards: the winding, its back-EMF, and the shaft that ties the two
 * together. A pin left unwired emits nothing (the part is on no net).
 */
export const rcd1027Mapper: Mapper = (comp, netLookup): SpiceEmission | null => {
  const plus = netLookup('+');
  const minus = netLookup('-');
  if (!plus || !minus) return null;
  const id = rcd1027Node(comp.id, '');
  const sense = `${id}_sense`;
  const a = `${id}_a`;
  const b = `${id}_b`;
  const c = `${id}_c`;
  const shaft = `${id}_shaft`;
  return {
    cards: [
      // The 0 V sense source: its branch current is what the part reads back
      // (and what a flyback diode's current shows up against).
      `V_${sense} ${plus} ${a} DC 0`,
      `R_${id}_w ${a} ${b} ${RCD1027_WINDING_OHMS}`,
      `L_${id}_w ${b} ${c} ${RCD1027_WINDING_HENRIES}`,
      // Back-EMF follows the shaft node, whose volts are rad/s.
      `B_${id}_bemf ${c} ${minus} V = ${RCD1027_KT}*V(${shaft})`,
      // Torque from the winding current, into the shaft's inertia.
      `B_${id}_tq 0 ${shaft} I = ${RCD1027_KT}*I(V_${sense})`,
      `C_${id}_j ${shaft} 0 ${RCD1027_INERTIA}`,
      `R_${id}_b ${shaft} 0 ${1 / RCD1027_DAMPING}`,
      // Coulomb friction, opposing whichever way the shaft turns.
      `B_${id}_f ${shaft} 0 I = ${RCD1027_FRICTION}*tanh(V(${shaft})/${FRICTION_EPS_RAD_S})`,
    ],
    modelsUsed: new Set<string>(),
    // The winding settles in a fraction of a PWM period (L/R = 1.5 us) while
    // the shaft averages the periods: a PWM-driven motor runs at the
    // duty-weighted mean of the two levels' speeds, so the pad that drives it
    // stays a static pad at its mean (velxio/velxio-prod#152, #164).
    pwmStatic: true,
  };
};

/** How long the part takes to settle after its pads change. */
export const rcd1027SettleS = (): number => RCD1027_SETTLE_S;

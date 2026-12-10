/**
 * The Faults panel's two pure pieces: the ordering/counts and the circuit
 * fingerprint that decides whether findings still describe the circuit.
 */
import { describe, expect, it } from 'vitest';
import { circuitSignature, summariseFaults } from '../utils/faultsSummary';
import type { CircuitWarning } from '../simulation/verify/circuitVerifier';

const err = (code: string, message = 'boom'): CircuitWarning =>
  ({ severity: 'error', code, message } as CircuitWarning);
const warn = (code: string, message = 'careful'): CircuitWarning =>
  ({ severity: 'warning', code, message } as CircuitWarning);

describe('summariseFaults', () => {
  it('keeps errors before warnings and counts both', () => {
    const s = summariseFaults({ errors: [err('short-circuit')], warnings: [warn('led-overcurrent')], componentsChecked: 4 });
    expect(s.total).toBe(2);
    expect(s.errors[0].code).toBe('short-circuit');
    expect(s.clean).toBe(false);
  });

  it('calls a run with no findings clean only when it inspected something', () => {
    expect(summariseFaults({ errors: [], warnings: [], componentsChecked: 3 }).clean).toBe(true);
    expect(summariseFaults({ errors: [], warnings: [], componentsChecked: 0 }).clean).toBe(false);
  });

  it('reports nothing before the first run', () => {
    const s = summariseFaults(null);
    expect(s.total).toBe(0);
    expect(s.clean).toBe(false);
  });
});

describe('circuitSignature', () => {
  const parts = [{ id: 'r1', type: 'resistor', properties: { value: '220' } }];
  const wires = [{ start: { componentId: 'r1', pin: '1' }, end: { componentId: 'led1', pin: 'a' } }];

  it('is stable across moves, which the verifier never looked at', () => {
    const a = circuitSignature([{ ...parts[0], x: 10 } as never], wires);
    const b = circuitSignature([{ ...parts[0], x: 400 } as never], wires);
    expect(a).toBe(b);
  });

  it('changes when a property value changes', () => {
    const a = circuitSignature(parts, wires);
    const b = circuitSignature([{ ...parts[0], properties: { value: '1000' } }], wires);
    expect(a).not.toBe(b);
  });

  it('changes when a wire moves to another pin', () => {
    const a = circuitSignature(parts, wires);
    const b = circuitSignature(parts, [{ start: { componentId: 'r1', pin: '2' }, end: { componentId: 'led1', pin: 'a' } }]);
    expect(a).not.toBe(b);
  });

  it('does not depend on the order parts are listed in', () => {
    const other = { id: 'led1', type: 'led', properties: {} };
    expect(circuitSignature([parts[0], other], wires)).toBe(circuitSignature([other, parts[0]], wires));
  });
});

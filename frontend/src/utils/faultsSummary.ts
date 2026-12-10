/**
 * Ordering and counts for the Faults panel.
 *
 * Errors come before warnings because a warning the user has to scroll past an
 * error to read is a warning that does not get read. Within a severity the
 * order the verifier produced is kept: it walks the circuit, so its order is
 * the circuit's.
 */
import type { CircuitWarning } from '../simulation/verify/circuitVerifier';

export interface FaultsSummary {
  errors: CircuitWarning[];
  warnings: CircuitWarning[];
  total: number;
  /** True when the verifier inspected the circuit and found nothing wrong. */
  clean: boolean;
}

export function summariseFaults(
  result: { errors: CircuitWarning[]; warnings: CircuitWarning[]; componentsChecked: number } | null,
): FaultsSummary {
  const errors = result?.errors ?? [];
  const warnings = result?.warnings ?? [];
  const total = errors.length + warnings.length;
  return {
    errors,
    warnings,
    total,
    clean: !!result && total === 0 && result.componentsChecked > 0,
  };
}

/**
 * A fingerprint of the circuit the findings came from.
 *
 * Position, colour and wire waypoints are left out: dragging a part across the
 * canvas changes nothing the verifier looked at. Component type, property
 * values and the wire endpoints are in, because those are exactly what the
 * netlist is built from. Live values a running part writes are not in
 * `properties` (the store keeps them aside), so a sensor moving does not make
 * a fresh result look stale.
 */
export function circuitSignature(
  components: ReadonlyArray<{ id: string; type?: unknown; properties?: Record<string, unknown> }>,
  wires: ReadonlyArray<{
    start: { componentId?: string; pin?: string };
    end: { componentId?: string; pin?: string };
  }>,
): string {
  const parts = [...components]
    .map((c) => {
      const props = Object.keys(c.properties ?? {})
        .sort()
        .map((k) => `${k}=${JSON.stringify((c.properties as Record<string, unknown>)[k])}`)
        .join(',');
      return `${c.id}|${String(c.type ?? '')}|${props}`;
    })
    .sort();
  const links = wires
    .map((w) => `${w.start.componentId ?? ''}:${w.start.pin ?? ''}>${w.end.componentId ?? ''}:${w.end.pin ?? ''}`)
    .sort();
  return `${parts.join(';')}#${links.join(';')}`;
}

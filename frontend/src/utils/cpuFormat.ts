/**
 * Formatting for the CPU panel: the numbers a user reads off a halted or
 * running guest.
 *
 * Every helper returns a string, and every one of them answers for a value the
 * engine could not report. That is the point: the panel shows what the engine
 * knows and an em dash where it knows nothing, never a zero that reads like a
 * measurement.
 */

/** Hex, padded to the width of the address space it came from. */
export function formatHex(value: number | undefined, pad = 8): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return `0x${(value >>> 0).toString(16).padStart(pad, '0')}`;
}

/** A cycle or instruction count, grouped so a long run stays readable. */
export function formatCount(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

/** A clock in Hz as MHz, to one decimal. */
export function formatMhz(hz: number | undefined): string {
  if (hz === undefined || !Number.isFinite(hz) || hz <= 0) return '—';
  return `${(hz / 1e6).toFixed(1)} MHz`;
}

/** Guest time in nanoseconds as seconds with three decimals. */
export function formatGuestTime(ns: number | undefined): string {
  if (ns === undefined || !Number.isFinite(ns) || ns < 0) return '—';
  return `${(ns / 1e9).toFixed(3)} s`;
}

/**
 * What the CPU panel says a board is doing.
 *
 * `running` alone is not enough: the store keeps that flag for a board whose
 * engine is not registered (the guest never started, or it was torn down), and
 * printing "Running" beside a row of dashes claims a measurement nobody took.
 * No engine is its own state, and it is the honest one.
 */
export function cpuStateLabel(hasEngine: boolean, running: boolean): 'no-engine' | 'running' | 'stopped' {
  if (!hasEngine) return 'no-engine';
  return running ? 'running' : 'stopped';
}

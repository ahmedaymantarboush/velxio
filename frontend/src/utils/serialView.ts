/**
 * Serial monitor view helpers: arrival times per line, text filter, hide
 * pattern, repeat collapsing. Pure, so tests drive them without React.
 *
 * Times are when the monitor first saw a line, not when the guest printed it.
 * Output reaches the monitor in animation-frame batches, so a time can be up
 * to one frame (about 16 ms) late, and lines that arrive while the monitor is
 * not mounted are stamped when it mounts.
 */

/** Remembers when each line of a growing text first appeared. */
export class LineClock {
  private prevLines: string[] = [];
  /** Arrival time (ms since epoch) for every complete line of the last text, same order. */
  times: number[] = [];

  /**
   * Feed the whole current text. Returns the times for its complete lines
   * (every line except a trailing partial one). Handles growth, clearing,
   * and a front-truncated text (lines dropped from the start).
   */
  update(text: string, now: number): number[] {
    const parts = text.split('\n');
    const complete = parts.slice(0, -1);
    const prev = this.prevLines;
    let keepFrom = -1; // index in prev that lines up with complete[0]
    for (let d = 0; d <= prev.length; d++) {
      const n = prev.length - d;
      if (n > complete.length) continue;
      let ok = true;
      for (let i = 0; i < n; i++) {
        if (prev[d + i] !== complete[i]) { ok = false; break; }
      }
      if (ok) { keepFrom = d; break; }
    }
    const kept = keepFrom < 0 ? [] : this.times.slice(keepFrom, prev.length);
    const next: number[] = kept.slice();
    while (next.length < complete.length) next.push(now);
    this.times = next;
    this.prevLines = complete;
    return next;
  }
}

export interface SerialViewOptions {
  /** Keep only lines containing this text (case-insensitive). Empty = all. */
  include: string;
  /** Drop lines containing this text (case-insensitive). Empty = none. */
  exclude: string;
  /** Replace runs of identical consecutive lines by one line plus a count. */
  collapse: boolean;
  /** Prefix each line with its arrival time. */
  timestamps: boolean;
}

export const DEFAULT_VIEW: SerialViewOptions = { include: '', exclude: '', collapse: false, timestamps: false };

export function formatClock(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** Split a comma list: "a, b" means a or b. */
function terms(s: string): string[] {
  return s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

export interface SerialViewResult {
  text: string;
  /** Complete lines before filtering. */
  total: number;
  /** Complete lines shown (a collapsed run counts as one). */
  shown: number;
}

/**
 * Build the text to display. `times[i]` belongs to the i-th complete line. A
 * trailing partial line (no newline yet) is shown only when it passes the
 * filter, with no time, so a prompt still appears while it is typed.
 */
export function buildSerialView(text: string, times: number[], opt: SerialViewOptions): SerialViewResult {
  const noop = !opt.include.trim() && !opt.exclude.trim() && !opt.collapse && !opt.timestamps;
  const parts = text.split('\n');
  const partial = parts.pop() ?? '';
  if (noop) return { text, total: parts.length, shown: parts.length };
  const inc = terms(opt.include);
  const exc = terms(opt.exclude);
  const pass = (line: string): boolean => {
    const l = line.toLowerCase();
    if (inc.length && !inc.some((t) => l.includes(t))) return false;
    if (exc.length && exc.some((t) => l.includes(t))) return false;
    return true;
  };
  const out: string[] = [];
  let shown = 0;
  let run: { line: string; first: number; n: number } | null = null;
  const flush = () => {
    if (!run) return;
    const pre = opt.timestamps ? `[${formatClock(run.first)}] ` : '';
    out.push(`${pre}${run.line}${run.n > 1 ? `  (x${run.n})` : ''}`);
    shown++;
    run = null;
  };
  parts.forEach((line, i) => {
    const raw = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!pass(raw)) return;
    const t = times[i] ?? 0;
    if (opt.collapse && run && run.line === raw) { run.n++; return; }
    flush();
    run = { line: raw, first: t, n: 1 };
    if (!opt.collapse) flush();
  });
  flush();
  const tail = partial && pass(partial) ? partial : '';
  return { text: out.length ? out.join('\n') + '\n' + tail : tail, total: parts.length, shown };
}

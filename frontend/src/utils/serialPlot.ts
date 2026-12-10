/**
 * serialPlot — turns a board's serial text into plottable series.
 *
 * The plotter shows the numbers the firmware prints as curves: one series per
 * number in a line, so `Serial.println("23.5,41.2")` draws two channels and
 * `Serial.print("t="); Serial.println(v)` draws one. That is the whole
 * contract; anything that is not a number is a separator.
 *
 * Only firmware output is read. The serial diagnostics we append
 * (`annotateSerialChunk` in utils/serialDiagnostics.ts) are prose with hex
 * codes and pin numbers in them, so their lines are dropped here instead of
 * being plotted as spikes nobody's sketch printed.
 */

/** Matches a decimal, a fraction or an exponent, with or without a sign. */
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** Annotations our serial diagnostics append start with this marker. */
export const ANNOTATION_PREFIX = '[velxio]';

/**
 * How many series the plotter draws. More numbers than this in a line are
 * dropped: four curves on one auto-scaled axis is already the limit of what
 * reads as data.
 */
export const MAX_SERIES = 4;

/** How many points per series the buffer keeps. */
export const DEFAULT_CAPACITY = 600;

/** Every number in one line of firmware output, in order. Empty when none. */
export function parsePlotValues(line: string): number[] {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(ANNOTATION_PREFIX)) return [];
  const out: number[] = [];
  for (const match of trimmed.matchAll(NUMBER)) {
    const value = Number(match[0]);
    if (Number.isFinite(value)) out.push(value);
  }
  return out;
}

/**
 * A fixed-length history per series. The oldest point is dropped when the
 * buffer is full, so a running sketch shows the last `capacity` samples.
 *
 * Points are kept in plain arrays: the plotter draws a few hundred points on
 * a canvas, and the copy a typed array would save is smaller than the cost of
 * resizing one on every push.
 */
export class PlotBuffer {
  readonly capacity: number;
  private readonly data: number[][] = [];
  /** Series the firmware has printed but the plotter does not draw. */
  private droppedSeries = 0;

  constructor(capacity: number = DEFAULT_CAPACITY) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  /** Series currently drawn (0..MAX_SERIES). */
  get seriesCount(): number {
    return this.data.length;
  }

  /** Points in the longest series. */
  get size(): number {
    return this.data.reduce((n, s) => Math.max(n, s.length), 0);
  }

  /** Series beyond MAX_SERIES that arrived and were not drawn. */
  get hiddenSeries(): number {
    return this.droppedSeries;
  }

  /** Append one line's numbers as one sample per series. */
  push(values: number[]): void {
    if (values.length === 0) return;
    if (values.length > this.data.length) {
      const wanted = Math.min(values.length, MAX_SERIES);
      while (this.data.length < wanted) this.data.push([]);
      this.droppedSeries = Math.max(this.droppedSeries, values.length - wanted);
    }
    for (let i = 0; i < this.data.length; i++) {
      const series = this.data[i];
      series.push(values[i] ?? NaN);
      if (series.length > this.capacity) series.splice(0, series.length - this.capacity);
    }
  }

  /** The points of one series, oldest first. */
  series(index: number): readonly number[] {
    return this.data[index] ?? [];
  }

  /** The newest value of each series. */
  lastValues(): number[] {
    return this.data.map((s) => s[s.length - 1] ?? NaN);
  }

  clear(): void {
    this.data.length = 0;
    this.droppedSeries = 0;
  }
}

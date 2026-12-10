/**
 * Rows for the pinout dock tab: every pad of the board on the canvas, in the
 * order the board is printed in, with the function its pin table reports and
 * what the pad is wired to right now.
 *
 * Three facts this table keeps apart, because a dash for each of them would
 * hide the one that matters:
 *   - no wire on the pad: `targets` is empty, the table shows a dash;
 *   - a wire whose other end names a part or a board: the table names it;
 *   - a wire whose other end names nothing it can resolve: `target.kind` is
 *     'unknown' and the table says what the endpoint literally is, so a broken
 *     reference reads as a broken reference instead of as "not connected".
 *
 * Nothing here is cached and nothing is remembered from an earlier render: the
 * pads come from the mounted board, the functions from the board's own pin
 * table, and the wires from the circuit as it is now.
 */
import type { PinFunction } from '../simulation/buses/pinFunctions';

export interface PinoutPad {
  pin: number;
  label: string;
}

export interface PinoutWireEnd {
  componentId: string;
  pinName: string;
}

export interface PinoutWire {
  start: PinoutWireEnd;
  end: PinoutWireEnd;
}

export interface PinoutComponent {
  id: string;
  type?: unknown;
  properties?: Record<string, unknown>;
}

export interface PinoutBoardRef {
  id: string;
  boardKind: string;
  name?: string;
}

export type PinoutTarget =
  | { kind: 'part'; text: string }
  | { kind: 'board'; text: string }
  /** A wire whose far end resolves to nothing in the circuit: say what it is. */
  | { kind: 'unknown'; text: string };

export interface PinoutRow {
  pin: number;
  label: string;
  functions: string[];
  /** Everything the pad is wired to. Empty means nothing is on the pad. */
  targets: PinoutTarget[];
}

/** 'UART0 TX', 'SPI2 MISO': the bus, its unit and the signal, as the pin table names them. */
export function formatPinFunction(fn: PinFunction): string {
  return `${fn.bus.toUpperCase()}${fn.unit} ${fn.signal.toUpperCase()}`;
}

function partName(c: PinoutComponent): string {
  const label = c.properties?.label;
  if (typeof label === 'string' && label.trim()) return label.trim();
  return String(c.type ?? c.id);
}

export interface PinoutInput {
  boardId: string;
  pads: ReadonlyArray<PinoutPad>;
  functionsFor: (pin: number) => PinFunction[];
  components: ReadonlyArray<PinoutComponent>;
  boards: ReadonlyArray<PinoutBoardRef>;
  wires: ReadonlyArray<PinoutWire>;
}

export function pinoutRows(input: PinoutInput): PinoutRow[] {
  const parts = new Map(input.components.map((c) => [c.id, c]));
  const boards = new Map(input.boards.map((b) => [b.id, b]));

  const resolve = (end: PinoutWireEnd): PinoutTarget => {
    const part = parts.get(end.componentId);
    if (part) return { kind: 'part', text: `${partName(part)} ${end.pinName}`.trim() };
    const board = boards.get(end.componentId);
    if (board) {
      const name = board.name?.trim() || board.boardKind;
      return { kind: 'board', text: `${name} ${end.pinName}`.trim() };
    }
    // Not a part, not a board: report the endpoint itself rather than a blank.
    return { kind: 'unknown', text: `${end.componentId} ${end.pinName}`.trim() };
  };

  return input.pads.map((pad) => {
    const functions = input.functionsFor(pad.pin).map(formatPinFunction);
    const targets: PinoutTarget[] = [];
    for (const wire of input.wires) {
      for (const [a, b] of [
        [wire.start, wire.end],
        [wire.end, wire.start],
      ] as const) {
        if (a.componentId !== input.boardId) continue;
        // A board pad is named by its silkscreen; the number is the fallback
        // for a wire stamped before the element published its pin names.
        if (a.pinName !== pad.label && a.pinName !== String(pad.pin)) continue;
        targets.push(resolve(b));
      }
    }
    return { pin: pad.pin, label: pad.label, functions, targets };
  });
}

/**
 * Load-time repair for wires saved against a board header that no longer
 * exists.
 *
 * The ESP32-S3-CAM header went from a 2x10 layout (store photo) to the real
 * 2x8 layout. A saved project with wires on a pad that is gone (4, 5, 6, 6.1,
 * 7, 10, 42, 48) would keep those wires: the pad cannot be found, so the wire
 * end falls back to the board corner and the wire still names a GPIO that is
 * no longer reachable from outside. Here those wires are dropped (or remapped
 * when the pad has an exact twin) and the caller tells the user. Never throws.
 */
import type { Wire } from '../types/wire';

interface PadMigration {
  /** Old pad name -> current pad name carrying the same copper. */
  remap: Record<string, string>;
  /** Old pad names with no pad on the current board. */
  removed: readonly string[];
}

const MIGRATIONS: Record<string, PadMigration> = {
  'esp32-s3-cam': {
    // Old second 3V3 pad is the same net as the remaining 3V3 pad.
    remap: { '3V3.1': '3V3' },
    // Old header pads that are not on the 2x8 header (camera GPIOs 4-7 and 10
    // are internal, 42 and 48 are not broken out).
    removed: ['4', '5', '6', '6.1', '7', '10', '42', '48'],
  },
};

export interface PadMigrationResult {
  wires: Wire[];
  /** Wires dropped because their pad is gone: board pad name and the wire id. */
  dropped: { wireId: string; pad: string; boardId: string }[];
  /** Wires moved to the equivalent current pad. */
  remapped: { wireId: string; from: string; to: string; boardId: string }[];
}

export function migrateBoardPadWires(
  boards: ReadonlyArray<{ id: string; boardKind: string }>,
  wires: Wire[],
): PadMigrationResult {
  const result: PadMigrationResult = { wires, dropped: [], remapped: [] };
  try {
    const byBoard = new Map<string, PadMigration>();
    for (const b of boards ?? []) {
      const m = MIGRATIONS[b.boardKind];
      if (m) byBoard.set(b.id, m);
    }
    if (byBoard.size === 0 || !Array.isArray(wires)) return result;

    const out: Wire[] = [];
    for (const w of wires) {
      let wire = w;
      let drop: { pad: string; boardId: string } | null = null;
      for (const end of ['start', 'end'] as const) {
        const ep = wire?.[end];
        const m = ep && byBoard.get(ep.componentId);
        if (!ep || !m) continue;
        const pad = String(ep.pinName);
        if (Object.prototype.hasOwnProperty.call(m.remap, pad)) {
          const to = m.remap[pad];
          wire = { ...wire, [end]: { ...ep, pinName: to } };
          result.remapped.push({ wireId: wire.id, from: pad, to, boardId: ep.componentId });
        } else if (m.removed.includes(pad)) {
          drop = { pad, boardId: ep.componentId };
          break;
        }
      }
      if (drop) result.dropped.push({ wireId: w.id, ...drop });
      else out.push(wire);
    }
    if (result.dropped.length > 0 || result.remapped.length > 0) result.wires = out;
  } catch {
    return { wires, dropped: [], remapped: [] };
  }
  return result;
}

/** One plain-language line for the notice shown after a load. */
export function describePadMigration(r: PadMigrationResult): string {
  const pads = [...new Set(r.dropped.map((d) => d.pad))].sort((a, b) => parseFloat(a) - parseFloat(b));
  const parts: string[] = [];
  if (r.dropped.length > 0) {
    parts.push(
      `${r.dropped.length} wire${r.dropped.length === 1 ? ' was' : 's were'} removed because the ESP32-S3-CAM board no longer has the pad${pads.length === 1 ? '' : 's'} ${pads.map((p) => 'IO' + p).join(', ')} (the header is now 2x8). Wire them again to a pad that exists.`,
    );
  }
  if (r.remapped.length > 0) {
    parts.push(
      `${r.remapped.length} wire${r.remapped.length === 1 ? ' was' : 's were'} moved to the matching 3V3 pad.`,
    );
  }
  return parts.join(' ');
}

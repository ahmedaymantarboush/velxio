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
    // are internal, 42 and 48 are not broken out; 'TBD' was the unverified 7th
    // left pad of the first 2x10 layout, 6.1 its later name).
    removed: ['4', '5', '6', '6.1', 'TBD', '7', '10', '42', '48'],
  },
};

export interface PadMigrationResult {
  wires: Wire[];
  /** Wires dropped because their pad is gone: board pad name and the wire id. */
  dropped: { wireId: string; pad: string; boardId: string }[];
  /** KEPT wires moved to the equivalent current pad. */
  remapped: { wireId: string; from: string; to: string; boardId: string }[];
  /** Wires dropped after a remap because an identical wire already exists. */
  duplicates: { wireId: string }[];
}

const endKey = (e: { componentId: string; pinName: string }) => `${e.componentId}\u0000${e.pinName}`;
const wireKey = (w: Wire) => [endKey(w.start), endKey(w.end)].sort().join('\u0001');

export function migrateBoardPadWires(
  boards: ReadonlyArray<{ id: string; boardKind: string }>,
  wires: Wire[],
): PadMigrationResult {
  const result: PadMigrationResult = { wires, dropped: [], remapped: [], duplicates: [] };
  try {
    const byBoard = new Map<string, PadMigration>();
    for (const b of boards ?? []) {
      const m = MIGRATIONS[b.boardKind];
      if (m) byBoard.set(b.id, m);
    }
    if (byBoard.size === 0 || !Array.isArray(wires)) return result;

    type Kept = { wire: Wire; remaps: PadMigrationResult['remapped'] };
    const kept: Kept[] = [];
    for (const w of wires) {
      let wire = w;
      const remaps: PadMigrationResult['remapped'] = [];
      let drop: { pad: string; boardId: string } | null = null;
      for (const end of ['start', 'end'] as const) {
        const ep = wire?.[end];
        const m = ep && byBoard.get(ep.componentId);
        if (!ep || !m) continue;
        const pad = String(ep.pinName);
        if (Object.prototype.hasOwnProperty.call(m.remap, pad)) {
          const to = m.remap[pad];
          wire = { ...wire, [end]: { ...ep, pinName: to } };
          remaps.push({ wireId: w.id, from: pad, to, boardId: ep.componentId });
        } else if (m.removed.includes(pad)) {
          drop = { pad, boardId: ep.componentId };
          break;
        }
      }
      if (drop) result.dropped.push({ wireId: w.id, ...drop });
      else kept.push({ wire, remaps });
    }

    // A remapped wire that now duplicates another wire is redundant.
    const seen = new Set(kept.filter((k) => k.remaps.length === 0).map((k) => wireKey(k.wire)));
    const out: Wire[] = [];
    for (const k of kept) {
      if (k.remaps.length > 0) {
        const key = wireKey(k.wire);
        if (seen.has(key)) {
          result.duplicates.push({ wireId: k.wire.id });
          continue;
        }
        seen.add(key);
        result.remapped.push(...k.remaps);
      }
      out.push(k.wire);
    }
    if (result.dropped.length > 0 || result.remapped.length > 0 || result.duplicates.length > 0) {
      result.wires = out;
    }
  } catch {
    return { wires, dropped: [], remapped: [], duplicates: [] };
  }
  return result;
}

/** How a removed pad is named in the notice. */
function padLabel(pad: string): string {
  if (pad === '6.1') return 'the second IO6 pad';
  if (pad === 'TBD') return 'the unlabeled 7th left pad';
  return 'IO' + pad;
}

/** One plain-language line for the notice shown after a load. */
export function describePadMigration(r: PadMigrationResult): string {
  const pads = [...new Set(r.dropped.map((d) => d.pad))].sort(
    (a, b) => (parseFloat(a) || 1e6) - (parseFloat(b) || 1e6) || a.localeCompare(b),
  );
  const plural = (n: number) => (n === 1 ? ' was' : 's were');
  const parts: string[] = [];
  if (r.dropped.length > 0) {
    parts.push(
      `${r.dropped.length} wire${plural(r.dropped.length)} removed because the ESP32-S3-CAM board no longer has ${pads.length === 1 ? 'this pad' : 'these pads'}: ${pads.map(padLabel).join(', ')} (the header is now 2x8). Wire them again to a pad that exists.`,
    );
  }
  if (r.remapped.length > 0) {
    parts.push(`${r.remapped.length} wire${plural(r.remapped.length)} moved to the matching 3V3 pad.`);
  }
  if (r.duplicates.length > 0) {
    parts.push(
      `${r.duplicates.length} wire${plural(r.duplicates.length)} removed because the same connection already existed.`,
    );
  }
  return parts.join(' ');
}

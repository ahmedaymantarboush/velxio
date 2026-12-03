/** Pure helpers behind the debug panel: address input, symbol search, hexdump rows. */
import type { ElfFunction } from './elfSymbols';

export type WatchKind = 'write' | 'read' | 'access';

export interface ResolvedAddress {
  addr: number;
  label: string;
  /** Size of the symbol, when the input named one. */
  size?: number;
}

/**
 * "0x3fc95888", "3fc95888", "xTickCount", "xTickCount+4" or a function name.
 * Hex without 0x is accepted only when it is not also a symbol name.
 */
export function resolveAddress(
  input: string,
  funcs: ElfFunction[],
  data: ElfFunction[],
): ResolvedAddress | null {
  const q = input.trim();
  if (!q) return null;
  const m = /^(.+?)\s*\+\s*(0x[0-9a-fA-F]+|\d+)$/.exec(q);
  const base = m ? m[1].trim() : q;
  const off = m ? (m[2].startsWith('0x') ? parseInt(m[2], 16) : parseInt(m[2], 10)) : 0;
  const sym = data.find((s) => s.name === base) ?? funcs.find((s) => s.name === base);
  if (sym) return { addr: (sym.addr + off) >>> 0, label: m ? q : sym.name, size: m ? undefined : sym.size || undefined };
  if (/^0x[0-9a-fA-F]{1,8}$/.test(base)) return { addr: (parseInt(base, 16) + off) >>> 0, label: q };
  if (/^[0-9a-fA-F]{5,8}$/.test(base)) return { addr: (parseInt(base, 16) + off) >>> 0, label: '0x' + q };
  return null;
}

/** Symbols whose name contains the text (case-insensitive), prefix matches first. */
export function filterSymbols(list: ElfFunction[], q: string, limit = 40): ElfFunction[] {
  const t = q.trim().toLowerCase();
  if (!t) return list.slice(0, limit);
  const starts: ElfFunction[] = [];
  const has: ElfFunction[] = [];
  for (const s of list) {
    const n = s.name.toLowerCase();
    if (n.startsWith(t)) starts.push(s);
    else if (n.includes(t)) has.push(s);
    if (starts.length >= limit) break;
  }
  return [...starts, ...has].slice(0, limit);
}

export interface HexRow {
  addr: number;
  bytes: number[];
  changed: boolean[];
  ascii: string;
}

/** 16 bytes per row. `prev` (same base address) marks bytes that differ from the last stop. */
export function hexdumpRows(bytes: Uint8Array, base: number, prev?: Uint8Array | null): HexRow[] {
  const rows: HexRow[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = Array.from(bytes.subarray(i, i + 16));
    rows.push({
      addr: (base + i) >>> 0,
      bytes: slice,
      changed: slice.map((b, j) => !!prev && i + j < prev.length && prev[i + j] !== b),
      ascii: slice.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join(''),
    });
  }
  return rows;
}

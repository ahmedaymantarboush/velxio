/**
 * Function symbols out of a 32-bit ELF, dependency-free (mirrors the
 * backend's esp32_elf_symbols.py). Used for the .elf a user uploads next to
 * a prebuilt firmware: the debug panel offers breakpoints by function name
 * and names the function the guest stopped in. In-app builds get the same
 * list from the compile response instead (debug_symbols).
 */

export interface ElfFunction {
  name: string;
  addr: number;
  size: number;
}

const SHT_SYMTAB = 2;
const STT_FUNC = 2;
const STT_OBJECT = 1;
/** Cap on symbols kept. A full ESP-IDF app links well over 4000 functions, and
 * a cap that drops the small ones loses exactly the names a backtrace needs. */
export const MAX_ELF_SYMBOLS = 40000;

export function elfFunctionSymbols(b: Uint8Array): ElfFunction[] {
  try {
    return parse(b, STT_FUNC);
  } catch {
    return [];
  }
}

/** Data symbols (variables) with an address and a size, address-sorted. */
export function elfObjectSymbols(b: Uint8Array): ElfFunction[] {
  try {
    return parse(b, STT_OBJECT);
  } catch {
    return [];
  }
}

function parse(b: Uint8Array, wantType: number): ElfFunction[] {
  if (b.length < 52 || b[0] !== 0x7f || b[1] !== 0x45 || b[2] !== 0x4c || b[3] !== 0x46) return [];
  if (b[4] !== 1) return []; // 32-bit only (every ESP32-class ELF)
  const le = b[5] === 1;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (off: number) => view.getUint16(off, le);
  const u32 = (off: number) => view.getUint32(off, le);

  const shoff = u32(32);
  const shentsize = u16(46);
  const shnum = u16(48);
  if (shoff === 0 || shnum === 0 || shentsize < 40) return [];

  const section = (i: number): [number, number, number, number] => {
    const off = shoff + i * shentsize;
    if (off + 40 > b.length) throw new Error('section header past EOF');
    return [u32(off + 4), u32(off + 16), u32(off + 20), u32(off + 24)];
  };

  const decoder = new TextDecoder('utf-8');
  const out: ElfFunction[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < shnum; i++) {
    const [shType, shOffset, shSize, shLink] = section(i);
    if (shType !== SHT_SYMTAB || shSize === 0) continue;
    const [, strOff, strSize] = section(shLink);
    if (strOff + strSize > b.length || shOffset + shSize > b.length) continue;

    const nameAt = (idx: number): string => {
      if (idx >= strSize) return '';
      const start = strOff + idx;
      let end = start;
      const limit = strOff + strSize;
      while (end < limit && b[end] !== 0) end++;
      return decoder.decode(b.subarray(start, end));
    };

    // ELF32 symbol entry: name(4) value(4) size(4) info(1) other(1) shndx(2)
    for (let off = shOffset; off + 16 <= shOffset + shSize; off += 16) {
      const stName = u32(off);
      const stValue = u32(off + 4);
      const stSize = u32(off + 8);
      const stInfo = b[off + 12];
      if ((stInfo & 0x0f) !== wantType || stValue === 0 || stName === 0) continue;
      const name = nameAt(stName);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, addr: stValue, size: stSize });
    }
  }

  let r = out;
  if (r.length > MAX_ELF_SYMBOLS) {
    r = [...r].sort((a, z) => z.size - a.size).slice(0, MAX_ELF_SYMBOLS);
  }
  r.sort((a, z) => a.addr - z.addr);
  return r;
}

/**
 * The innermost function containing `addr` (address-sorted list, binary
 * search). A size-0 symbol (assembly stubs, some IDF entries) is treated as
 * extending to the next symbol's address.
 */
export function functionAt(symbols: ElfFunction[], addr: number): ElfFunction | null {
  let lo = 0;
  let hi = symbols.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (symbols[mid].addr <= addr) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return null;
  const fn = symbols[best];
  const end = fn.size > 0 ? fn.addr + fn.size : best + 1 < symbols.length ? symbols[best + 1].addr : fn.addr + 4;
  return addr < end ? fn : null;
}

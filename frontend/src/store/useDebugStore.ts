/**
 * Debug panel store (ESP32 QEMU boards).
 *
 * Holds the function symbols the panel resolves breakpoints and stop
 * positions with. They come from two places:
 *  - in-app builds: the compile response's `debug_symbols` (the backend reads
 *    them out of velxio-sketch.elf — see utils/boardCompile.ts);
 *  - uploaded firmware: the .elf the user adds to the upload, parsed in the
 *    browser (utils/elfSymbols.ts, see utils/firmwareLoader.ts).
 *
 * `symbolsRevision` bumps on every set so the panel can tell stale symbols
 * (from an older program) apart from current ones.
 */

import { create } from 'zustand';
import type { ElfFunction } from '../utils/elfSymbols';

export interface DebugBreakpoint {
  addr: number;
  /** Function name when the breakpoint was set by name; hex otherwise. */
  label: string;
}

interface DebugState {
  /** Address-sorted function symbols of the program on the board, if known. */
  symbols: ElfFunction[];
  symbolsRevision: number;
  /** Where the symbols came from, for the panel's footer. */
  symbolsSource: 'compile' | 'elf' | null;
  /** Address-sorted variables of the program (for watch by name). */
  dataSymbols: ElfFunction[];
  breakpoints: DebugBreakpoint[];

  setDataSymbols(symbols: ElfFunction[]): void;
  setSymbols(symbols: ElfFunction[], source: 'compile' | 'elf'): void;
  clearSymbols(): void;
  addBreakpoint(bp: DebugBreakpoint): void;
  removeBreakpoint(addr: number): void;
}

export const useDebugStore = create<DebugState>((set) => ({
  symbols: [],
  symbolsRevision: 0,
  symbolsSource: null,
  dataSymbols: [],
  breakpoints: [],

  setDataSymbols: (dataSymbols) => set({ dataSymbols }),
  setSymbols: (symbols, source) =>
    set((s) => ({ symbols, symbolsSource: source, symbolsRevision: s.symbolsRevision + 1 })),
  clearSymbols: () =>
    set((s) => ({ symbols: [], dataSymbols: [], symbolsSource: null, symbolsRevision: s.symbolsRevision + 1 })),
  addBreakpoint: (bp) =>
    set((s) => (s.breakpoints.some((b) => b.addr === bp.addr)
      ? s
      : { breakpoints: [...s.breakpoints, bp] })),
  removeBreakpoint: (addr) =>
    set((s) => ({ breakpoints: s.breakpoints.filter((b) => b.addr !== addr) })),
}));

/**
 * Serial plotter panel state.
 *
 * `open` mirrors the oscilloscope's store shape so the two panels open the same
 * way from the menu and the page. `clearEpoch` is bumped by Clear: the panel
 * watches it and empties its buffer, which keeps the button free of a ref into
 * the component.
 */
import { create } from 'zustand';

interface PlotterState {
  open: boolean;
  paused: boolean;
  clearEpoch: number;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setPaused: (paused: boolean) => void;
  togglePaused: () => void;
  clear: () => void;
}

export const usePlotterStore = create<PlotterState>((set) => ({
  open: false,
  paused: false,
  clearEpoch: 0,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setPaused: (paused) => set({ paused }),
  togglePaused: () => set((s) => ({ paused: !s.paused })),
  clear: () => set((s) => ({ clearEpoch: s.clearEpoch + 1 })),
}));

/**
 * CPU panel open state. Same shape as the oscilloscope and plotter stores so
 * every panel opens the same way from the View menu.
 */
import { create } from 'zustand';

interface CpuPanelState {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useCpuPanelStore = create<CpuPanelState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
}));

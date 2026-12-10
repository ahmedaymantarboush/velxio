/** Faults panel open state, same shape as the other panel stores. */
import { create } from 'zustand';

interface FaultsPanelState {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useFaultsPanelStore = create<FaultsPanelState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
}));

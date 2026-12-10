/** Component state table open state, same shape as the other panel stores. */
import { create } from 'zustand';

interface ComponentStateState {
  open: boolean;
  filter: string;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setFilter: (filter: string) => void;
}

export const useComponentStateStore = create<ComponentStateState>((set) => ({
  open: false,
  filter: '',
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setFilter: (filter) => set({ filter }),
}));

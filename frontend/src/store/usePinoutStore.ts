/** Pinout dock tab open state, same shape as the other panel stores. */
import { create } from 'zustand';

interface PinoutState {
  open: boolean;
  /** Board the tab shows; empty means the active board, else the first one. */
  boardId: string;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setBoardId: (boardId: string) => void;
}

export const usePinoutStore = create<PinoutState>((set) => ({
  open: false,
  boardId: '',
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setBoardId: (boardId) => set({ boardId }),
}));

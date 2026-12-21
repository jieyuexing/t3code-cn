import { create } from "zustand";

interface ScheduledTasksStoreState {
  readonly open: boolean;
  readonly disabledExpanded: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggleDisabledExpanded: () => void;
}

/** Memory only: a reload returns to the thread list with the disabled block folded. */
export const useScheduledTasksStore = create<ScheduledTasksStoreState>()((set) => ({
  open: false,
  disabledExpanded: false,
  setOpen: (open) => set({ open }),
  toggleDisabledExpanded: () => set((state) => ({ disabledExpanded: !state.disabledExpanded })),
}));

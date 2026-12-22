import { create } from "zustand";

interface ScheduledTasksStoreState {
  readonly open: boolean;
  readonly listScrollTop: number;
  readonly disabledExpanded: boolean;
  readonly openPanel: (listScrollTop: number) => void;
  readonly closePanel: () => void;
  readonly toggleDisabledExpanded: () => void;
}

/** Memory only: a reload returns to the thread list with the disabled block folded. */
export const useScheduledTasksStore = create<ScheduledTasksStoreState>()((set) => ({
  open: false,
  listScrollTop: 0,
  disabledExpanded: false,
  openPanel: (listScrollTop) => set({ open: true, listScrollTop }),
  closePanel: () => set({ open: false }),
  toggleDisabledExpanded: () => set((state) => ({ disabledExpanded: !state.disabledExpanded })),
}));

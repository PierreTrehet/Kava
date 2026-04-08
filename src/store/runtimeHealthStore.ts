import { create } from 'zustand';
import {
  checkRuntimeHealth,
  updateYtdlpRuntime,
  type RuntimeHealthSnapshot
} from '@/lib/ipc';

type RuntimeHealthState = {
  snapshot: RuntimeHealthSnapshot | null;
  checking: boolean;
  updating: boolean;
  startupToastShown: boolean;
  check: (includeRemote?: boolean) => Promise<RuntimeHealthSnapshot>;
  updateYtDlp: () => Promise<RuntimeHealthSnapshot>;
  markStartupToastShown: () => void;
  resetStartupToast: () => void;
};

export const useRuntimeHealthStore = create<RuntimeHealthState>((set) => ({
  snapshot: null,
  checking: false,
  updating: false,
  startupToastShown: false,
  check: async (includeRemote = false) => {
    set({ checking: true });
    try {
      const snapshot = await checkRuntimeHealth({ includeRemote });
      set({ snapshot, checking: false });
      return snapshot;
    } catch (error) {
      set({ checking: false });
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  updateYtDlp: async () => {
    set({ updating: true });
    try {
      const snapshot = await updateYtdlpRuntime();
      set({ snapshot, updating: false });
      return snapshot;
    } catch (error) {
      set({ updating: false });
      throw error instanceof Error ? error : new Error(String(error));
    }
  },
  markStartupToastShown: () => set({ startupToastShown: true }),
  resetStartupToast: () => set({ startupToastShown: false })
}));

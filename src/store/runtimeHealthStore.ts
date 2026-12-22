import { create } from 'zustand';
import { isTauriApp } from '@/lib/tauri';
import {
  checkRuntimeHealth,
  maintainPackages,
  updateYtdlpRuntime,
  type MaintenanceMode,
  type MaintenanceReport,
  type MaintenanceEvent,
  type UpdateProgress,
  type RuntimeHealthSnapshot
} from '@/lib/ipc';

type RuntimeHealthState = {
  snapshot: RuntimeHealthSnapshot | null;
  maintenance: MaintenanceReport | null;
  running: MaintenanceMode | null;
  event: MaintenanceEvent | null;
  failure: string | null;
  checking: boolean;
  updating: boolean;
  maintain: (mode: MaintenanceMode) => Promise<MaintenanceReport>;
  check: (includeRemote?: boolean) => Promise<RuntimeHealthSnapshot>;
  updateYtDlp: (
    onProgress: (value: UpdateProgress) => void
  ) => Promise<RuntimeHealthSnapshot>;
};

let healthRequest: Promise<RuntimeHealthSnapshot> | null = null;
let requestingRemote = false;
let operation: Promise<MaintenanceReport> | null = null;

export const useRuntimeHealthStore = create<RuntimeHealthState>((set, get) => ({
  snapshot: null,
  maintenance: null,
  running: null,
  event: null,
  failure: null,
  checking: false,
  updating: false,
  maintain: async (mode) => {
    if (operation) {
      if (get().running !== 'status' || mode === 'status') return operation;
      await operation.catch(() => undefined);
      if (operation) return operation;
    }
    set({ running: mode, event: null, failure: null });
    let active = true;
    operation = maintainPackages(mode, (event) => {
      if (active) set({ event });
    })
      .then(async (maintenance) => {
        set({ maintenance });
        // Refresh a visible/cached set of diagnostics only when a tool actually changed.
        // A routine launch with a valid date cache should not spawn four processes.
        if (
          mode === 'check' ||
          mode === 'install' ||
          (maintenance.updated.length && (get().snapshot || healthRequest))
        ) {
          if (healthRequest) await healthRequest.catch(() => undefined);
          await get()
            .check(false)
            .catch(() => undefined);
        }
        return maintenance;
      })
      .catch((error) => {
        const code = error instanceof Error ? error.message : String(error);
        if (code !== 'UPDATE_CANCELLED') set({ failure: code });
        throw new Error(code);
      })
      .finally(() => {
        active = false;
        operation = null;
        set({ running: null, event: null });
      });
    return operation;
  },
  check: async (includeRemote = false) => {
    if (healthRequest) {
      if (!includeRemote || requestingRemote) return healthRequest;
      await healthRequest.catch(() => undefined);
      if (healthRequest) return healthRequest;
    }
    set({ checking: true });
    requestingRemote = includeRemote;
    healthRequest = checkRuntimeHealth({ includeRemote })
      .then((snapshot) => {
        set({ snapshot });
        return snapshot;
      })
      .finally(() => {
        healthRequest = null;
        requestingRemote = false;
        set({ checking: false });
      });
    return healthRequest;
  },
  updateYtDlp: async (onProgress) => {
    set({ updating: true });
    try {
      const snapshot = await updateYtdlpRuntime(onProgress);
      set({ snapshot, updating: false });
      if (isTauriApp())
        await get()
          .maintain('status')
          .catch(() => undefined);
      return snapshot;
    } catch (error) {
      set({ updating: false });
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}));

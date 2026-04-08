import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import { isTauriApp } from "@/lib/tauri";
import {
  convertControl,
  convertList,
  convertRemove,
  type ConversionEventPayload,
  type ConversionJob
} from "@/lib/ipc";

const CONVERSION_EVENT = "conversion://job";

const toMessage = (input: unknown) => {
  if (input instanceof Error) {
    return input.message;
  }
  if (typeof input === "string") {
    return input;
  }
  try {
    return JSON.stringify(input);
  } catch (error) {
    return "Unexpected error";
  }
};

type ConversionStore = {
  jobs: ConversionJob[];
  loading: boolean;
  error?: string;
  refresh: () => Promise<void>;
  cancel: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

let conversionListener: Promise<UnlistenFn> | null = null;

export const useConversionStore = create<ConversionStore>((set) => {
  if (isTauriApp() && !conversionListener) {
    const listener = listen<ConversionEventPayload>(CONVERSION_EVENT, (event) => {
      const { job, removed } = event.payload;
      set((state) => {
        const next = [...state.jobs];
        const index = next.findIndex((existing) => existing.id === job.id);
        if (removed) {
          if (index >= 0) {
            next.splice(index, 1);
          }
        } else if (index >= 0) {
          next[index] = job;
        } else {
          next.push(job);
        }
        return { ...state, jobs: next };
      });
    });

    conversionListener = listener;
    listener.catch((error) => {
      console.error("Unable to attach conversion listener", error);
      conversionListener = null;
    });
  }

  return {
    jobs: [],
    loading: false,
    async refresh() {
      set((state) => ({ ...state, loading: true, error: undefined }));
      try {
        const snapshot = await convertList();
        set((state) => ({ ...state, jobs: snapshot, loading: false, error: undefined }));
      } catch (error) {
        set((state) => ({ ...state, loading: false, error: toMessage(error) }));
      }
    },
    async cancel(id) {
      try {
        await convertControl(id, "cancel");
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async remove(id) {
      try {
        await convertRemove(id);
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    }
  };
});

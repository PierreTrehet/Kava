import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import { isTauriApp } from "@/lib/tauri";

import {
  cancelJob,
  enqueueDownload,
  EnqueueDownloadPayload,
  getQueueSnapshot,
  pauseJob,
  removeJob,
  resumeJob,
  DownloadJob,
  QueueEventPayload
} from "@/lib/ipc";
import { QUEUE_EVENT } from "@/lib/events";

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

type QueueStore = {
  jobs: DownloadJob[];
  loading: boolean;
  error?: string;
  refresh: () => Promise<void>;
  enqueue: (payload: EnqueueDownloadPayload) => Promise<string | undefined>;
  pause: (id: string) => Promise<void>;
  resume: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  remove: (id: string, deleteFile?: boolean) => Promise<void>;
};

let queueEventListener: Promise<UnlistenFn> | null = null;

export const useQueueStore = create<QueueStore>((set) => {
  if (isTauriApp() && !queueEventListener) {
    const listenerPromise = listen<QueueEventPayload>(QUEUE_EVENT, (event) => {
      const { job, removed } = event.payload;
      set((state) => {
        const nextJobs = [...state.jobs];
        const index = nextJobs.findIndex((existing) => existing.id === job.id);
        if (removed) {
          if (index >= 0) {
            nextJobs.splice(index, 1);
          }
        } else if (index >= 0) {
          nextJobs[index] = job;
        } else {
          nextJobs.push(job);
        }
        return { ...state, jobs: nextJobs };
      });
    });

    queueEventListener = listenerPromise;

    listenerPromise.catch((error) => {
      console.error("Unable to attach queue listener", error);
      queueEventListener = null;
    });
  }

  return {
    jobs: [],
    loading: false,
    error: undefined,
    async refresh() {
      set((state) => ({ ...state, loading: true, error: undefined }));
      try {
        const snapshot = await getQueueSnapshot();
        set((state) => ({ ...state, jobs: snapshot.jobs, loading: false, error: undefined }));
      } catch (error) {
        set((state) => ({ ...state, loading: false, error: toMessage(error) }));
      }
    },
    async enqueue(payload) {
      try {
        console.log("[queue] enqueue", payload);
        const response = await enqueueDownload(payload);
        console.log("[queue] enqueue success", response);
        return response.ids?.[0] ?? response.id;
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async pause(id) {
      try {
        await pauseJob({ id });
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async resume(id) {
      try {
        await resumeJob({ id });
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async cancel(id) {
      try {
        await cancelJob({ id });
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async remove(id, deleteFile = false) {
      try {
        await removeJob({ id, deleteFile });
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    }
  };
});

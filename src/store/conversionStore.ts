import { createJobFeed, type JobFeed } from './jobFeed';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { isTauriApp } from '@/lib/tauri';
import {
  convertControl,
  convertList,
  convertRemove,
  type ConversionEventPayload,
  type ConversionJob
} from '@/lib/ipc';

const CONVERSION_EVENT = 'conversion://job';

const toMessage = (input: unknown) => {
  if (input instanceof Error) {
    return input.message;
  }
  if (typeof input === 'string') {
    return input;
  }
  try {
    return JSON.stringify(input);
  } catch {
    return 'Unexpected error';
  }
};

type ConversionStore = JobFeed<ConversionJob> & {
  refresh: () => Promise<void>;
  cancel: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

let conversionListener: Promise<UnlistenFn> | null = null;

export const useConversionStore = create<ConversionStore>((set, get) => {
  const feed = createJobFeed<ConversionJob>(set, (job) => job.status === 'done');
  if (isTauriApp() && !conversionListener) {
    const listener = listen<ConversionEventPayload>(CONVERSION_EVENT, (event) => feed.apply(event.payload));
    conversionListener = listener;
    listener.catch((error) => {
      console.error('Unable to attach conversion listener', error);
      conversionListener = null;
    });
  }

  return {
    jobs: [],
    completed: null,
    loading: false,
    refresh: () =>
      feed.refresh(async () => {
        await conversionListener?.catch(() => undefined);
        return convertList();
      }),
    async cancel(id) {
      try {
        await convertControl(id, 'cancel');
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async remove(id) {
      try {
        await convertRemove(id);
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    }
  };
});

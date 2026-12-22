import { createJobFeed, type JobFeed } from './jobFeed';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { isTauriApp } from '@/lib/tauri';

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
} from '@/lib/ipc';
import { invokeCommand } from '@/lib/invokeCommand';
import { recordServiceUse, restoreCompletedChecks } from '@/lib/platformChecks';
import { QUEUE_EVENT } from '@/lib/events';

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

export type BatchAction = 'pause' | 'resume' | 'retry' | 'clear';

type QueueStore = JobFeed<DownloadJob> & {
  controlBatch: (ids: string[], action: BatchAction) => Promise<void>;
  refresh: () => Promise<void>;
  enqueue: (payload: EnqueueDownloadPayload) => Promise<string | undefined>;
  pause: (id: string) => Promise<void>;
  resume: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  remove: (id: string, deleteFile?: boolean) => Promise<void>;
};

let queueEventListener: Promise<UnlistenFn> | null = null;

export const useQueueStore = create<QueueStore>((set, get) => {
  const feed = createJobFeed<DownloadJob>(set, (job) => job.state === 'done');
  if (isTauriApp() && !queueEventListener) {
    const listenerPromise = listen<QueueEventPayload>(QUEUE_EVENT, (event) => {
      const payload = event.payload;
      const before = get().jobs;
      feed.apply(payload);
      if (payload.removed) return;
      // A metadata edit can also emit a finished job. Only count an actual
      // transition into a terminal state, never a move or playlist change.
      const changed = 'jobs' in payload ? payload.jobs : [payload.job];
      const prior =
        changed.length > 1
          ? new Map(before.map((job) => [job.id, job.state]))
          : undefined;
      for (const job of changed) {
        if (
          job.state !== 'done' &&
          !(job.state === 'error' && job.error === 'SERVICE_UNAVAILABLE')
        )
          continue;
        const previous = prior
          ? prior.get(job.id)
          : before.find((item) => item.id === job.id)?.state;
        if (!previous || previous === job.state) continue;
        recordServiceUse(
          job.webpage_url || job.url,
          job.state === 'done' ? 'download' : 'transferFailure'
        );
      }
    });
    queueEventListener = listenerPromise;

    listenerPromise.catch((error) => {
      console.error('Unable to attach queue listener', error);
      queueEventListener = null;
    });
  }

  return {
    jobs: [],
    completed: null,
    loading: false,
    refresh: () =>
      feed.refresh(async () => {
        await queueEventListener?.catch(() => undefined);
        const { jobs } = await getQueueSnapshot();
        restoreCompletedChecks(jobs);
        return jobs;
      }),
    async controlBatch(ids, action) {
      if (!ids.length) return;
      await invokeCommand<number>(
        'queue_control_batch',
        { ids, action },
        (mocks) => {
          for (const id of ids) {
            mocks.controlBrowserJob(
              id,
              action === 'clear'
                ? 'remove'
                : action === 'retry'
                  ? 'resume'
                  : action
            );
          }
          return ids.length;
        }
      );
      // One read after all writes. Wait out an older in-flight snapshot first.
      await feed.wait();
      await get().refresh();
    },
    async enqueue(payload) {
      try {
        const response = await enqueueDownload(payload);
        if (!isTauriApp()) await get().refresh();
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
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async resume(id) {
      try {
        await resumeJob({ id });
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async cancel(id) {
      try {
        await cancelJob({ id });
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    },
    async remove(id, deleteFile = false) {
      try {
        await removeJob({ id, deleteFile });
        if (!isTauriApp()) await get().refresh();
      } catch (error) {
        const message = toMessage(error);
        set((state) => ({ ...state, error: message }));
        throw new Error(message);
      }
    }
  };
});

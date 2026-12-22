// A snapshot can arrive after newer events. Replay only the last change for
// each id (including removals). Never turn the initial history into a batch
// of fresh completions or rebuild completed lists for progress-only events.
export type JobFeed<T> = {
  jobs: T[];
  completed: T[] | null;
  loading: boolean;
  error?: string;
};

type Event<T> = ({ job: T } | { jobs: T[] }) & { removed: boolean };
type SetFeed<T> = (update: Partial<JobFeed<T>> | ((state: JobFeed<T>) => Partial<JobFeed<T>>)) => void;

export function createJobFeed<T extends { id: string }>(set: SetFeed<T>, isComplete: (job: T) => boolean) {
  let pending: Promise<void> | null = null;
  const changes = new Map<string, T | null>();

  const apply = (event: Event<T>) => {
    const changed = 'jobs' in event ? event.jobs : [event.job];
    if (!changed.length) return;
    if (pending) {
      for (const job of changed) changes.set(job.id, event.removed ? null : job);
    }
    set((state) => {
      let jobs: T[];
      let affectsCompleted = false;
      if (changed.length === 1) {
        const job = changed[0];
        const index = state.jobs.findIndex((item) => item.id === job.id);
        if (index < 0 && event.removed) return state;
        affectsCompleted = isComplete(job) || (index >= 0 && isComplete(state.jobs[index]));
        jobs = state.jobs.slice();
        if (event.removed) jobs.splice(index, 1);
        else if (index < 0) jobs.push(job);
        else jobs[index] = job;
      } else {
        const byId = new Map(state.jobs.map((job) => [job.id, job]));
        for (const job of changed) {
          if (event.removed) byId.delete(job.id);
          else byId.set(job.id, job);
        }
        jobs = [...byId.values()];
        affectsCompleted = true;
      }
      return {
        jobs,
        completed: affectsCompleted && state.completed ? jobs.filter(isComplete) : state.completed
      };
    });
  };

  const refresh = (read: () => Promise<T[]>) => {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(read)
      .then((snapshot) => {
        const byId = new Map(snapshot.map((job) => [job.id, job]));
        for (const [id, job] of changes) {
          if (job) byId.set(id, job);
          else byId.delete(id);
        }
        const jobs = [...byId.values()];
        set({ jobs, completed: jobs.filter(isComplete), loading: false, error: undefined });
      })
      .catch((error: unknown) => {
        set((state) => ({
          loading: false,
          completed: state.completed ?? state.jobs.filter(isComplete),
          error: error instanceof Error ? error.message : String(error)
        }));
      })
      .finally(() => {
        changes.clear();
        pending = null;
      });
    set({ loading: true, error: undefined });
    return pending;
  };

  return { apply, refresh, wait: () => pending };
}

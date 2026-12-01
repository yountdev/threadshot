export const UNDO_DELAY_MS = 6000;

type Commit = (id: string, keepalive: boolean) => Promise<void>;

interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

// Holds deletes back so they can be undone. Only one waits at a time: a new
// delete sends the one before it straight away.
export class DelayedDeletes {
  #pending: { id: string; handle: unknown } | null = null;
  #commit: Commit;
  #onError: (id: string, problem: unknown) => void;
  #delay: number;
  #timers: Timers;

  constructor(
    commit: Commit,
    onError: (id: string, problem: unknown) => void,
    delay = UNDO_DELAY_MS,
    timers: Timers = realTimers
  ) {
    this.#commit = commit;
    this.#onError = onError;
    this.#delay = delay;
    this.#timers = timers;
  }

  get pendingId() {
    return this.#pending?.id ?? null;
  }

  schedule(id: string) {
    this.flush();
    this.#pending = { id, handle: this.#timers.set(() => this.flush(), this.#delay) };
  }

  // Stops the clock while someone is reading or reaching for Undo.
  hold() {
    if (this.#pending) {
      this.#timers.clear(this.#pending.handle);
      this.#pending.handle = null;
    }
  }

  release() {
    if (this.#pending && this.#pending.handle === null) {
      this.#pending.handle = this.#timers.set(() => this.flush(), this.#delay);
    }
  }

  cancel() {
    const pending = this.#pending;
    if (pending) {
      this.#timers.clear(pending.handle);
      this.#pending = null;
    }
    return pending?.id ?? null;
  }

  // keepalive lets the request finish after the page is gone.
  flush(keepalive = false) {
    const id = this.cancel();
    if (id !== null) {
      this.#commit(id, keepalive).catch((problem) => this.#onError(id, problem));
    }
  }
}

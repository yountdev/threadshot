type Commit = (id: string, keepalive: boolean) => Promise<void>;

// Holds a delete back so it can be undone until dismissed, replaced by another
// delete, or flushed on page leave. Only one waits at a time: a new delete
// sends the one before it right away.
export class DelayedDeletes {
  #pending: string | null = null;
  #commit: Commit;
  #onError: (id: string, problem: unknown) => void;

  constructor(commit: Commit, onError: (id: string, problem: unknown) => void) {
    this.#commit = commit;
    this.#onError = onError;
  }

  get pendingId() {
    return this.#pending;
  }

  schedule(id: string) {
    this.flush();
    this.#pending = id;
  }

  cancel() {
    const pending = this.#pending;
    this.#pending = null;
    return pending;
  }

  // keepalive lets the request finish after the page is gone.
  flush(keepalive = false) {
    const id = this.cancel();
    if (id !== null) {
      this.#commit(id, keepalive).catch((problem) => this.#onError(id, problem));
    }
  }
}

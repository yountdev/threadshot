import type { HistoryEntry } from "./accountCore";
import { DelayedDeletes } from "./delayedDeletes.ts";

export interface HistoryRemovalList {
  get: () => HistoryEntry[];
  set: (entries: HistoryEntry[]) => void;
  onError: (message: string) => void;
  onChange?: (before: string[], after: string[]) => void;
}

export interface HistoryRemovalAdapter {
  deleteExport: (id: string, keepalive: boolean) => Promise<void>;
  errorMessage: (error: unknown) => string;
  tick?: () => Promise<void>;
  onLastChange?: (entry: HistoryEntry | null) => void;
  findNeighborId?: (id: string) => string | undefined;
  focusDeleteButton?: (id: string) => boolean;
  focusUndoButton?: () => void;
  listenPageLeave?: (leave: () => void) => () => void;
  delayMs?: number;
  timers?: {
    set: (run: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  };
}

// Hides a history row right away and holds the delete back for a few
// seconds, so the toast can undo it. The thumbnail goes when the server
// deletes the entry, so it stays until then.
export class HistoryRemovalCore {
  last: HistoryEntry | null = null;

  #list: HistoryRemovalList;
  #adapter: HistoryRemovalAdapter;
  #removed: Record<string, { entry: HistoryEntry; index: number }> = {};
  #deletes: DelayedDeletes;

  constructor(list: HistoryRemovalList, adapter: HistoryRemovalAdapter) {
    this.#list = list;
    this.#adapter = adapter;
    this.#deletes = new DelayedDeletes(
      async (id, keepalive) => {
        if (this.last?.id === id) {
          this.#setLast(null);
        }
        await this.#adapter.deleteExport(id, keepalive);
        delete this.#removed[id];
      },
      (id, problem) => {
        this.#restore(id);
        this.#list.onError(this.#adapter.errorMessage(problem));
      },
      adapter.delayMs,
      adapter.timers
    );
  }

  #setLast(entry: HistoryEntry | null) {
    this.last = entry;
    this.#adapter.onLastChange?.(entry);
  }

  // Sends a waiting delete when the page goes away, so it isn't lost.
  listen() {
    const leave = () => this.#deletes.flush(true);
    return this.#adapter.listenPageLeave ? this.#adapter.listenPageLeave(leave) : () => leave();
  }

  remove = async (id: string) => {
    const entries = this.#list.get();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      return;
    }
    const neighbor = this.#adapter.findNeighborId?.(id);

    const entry = entries[index];
    this.#removed[id] = { entry, index };
    this.#list.set(entries.filter((item) => item.id !== id));
    this.#list.onChange?.(entry.tags, []);
    this.#deletes.schedule(id);
    this.#setLast(entry);

    await this.#adapter.tick?.();
    if (!neighbor || !this.#adapter.focusDeleteButton?.(neighbor)) {
      this.#adapter.focusUndoButton?.();
    }
  };

  undo = async () => {
    const id = this.#deletes.cancel();
    this.#setLast(null);
    if (id === null || !this.#restore(id)) {
      return;
    }
    await this.#adapter.tick?.();
    this.#adapter.focusDeleteButton?.(id);
  };

  flush() {
    this.#setLast(null);
    this.#deletes.flush();
  }

  // Clearing everything deletes this entry too, so don't send it twice.
  forget() {
    this.#deletes.cancel();
    this.#removed = {};
    this.#setLast(null);
  }

  hold() {
    this.#deletes.hold();
  }

  release() {
    this.#deletes.release();
  }

  #restore(id: string) {
    const removed = this.#removed[id];
    if (!removed) {
      return false;
    }
    delete this.#removed[id];
    const entries = [...this.#list.get()];
    if (entries.some((item) => item.id === id)) {
      return false;
    }
    entries.splice(Math.min(removed.index, entries.length), 0, removed.entry);
    this.#list.set(entries);
    this.#list.onChange?.([], removed.entry.tags);
    return true;
  }
}

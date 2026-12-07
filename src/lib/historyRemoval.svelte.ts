import { tick } from "svelte";

import { account, errorMessage, type HistoryEntry } from "./account.svelte";
import { DelayedDeletes } from "./delayedDeletes";

interface List {
  get: () => HistoryEntry[];
  set: (entries: HistoryEntry[]) => void;
  onError: (message: string) => void;
  onChange?: (before: string[], after: string[]) => void;
}

const deleteButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-history-id="${CSS.escape(id)}"] [data-history-delete]`);

// Hides a history row right away and holds the delete back for a few
// seconds, so the toast can undo it. The thumbnail goes when the server
// deletes the entry, so it stays until then.
export class HistoryRemoval {
  // The entry the toast offers to bring back.
  last = $state<HistoryEntry | null>(null);
  undoButton = $state<HTMLButtonElement>();

  #list: List;
  #removed: Record<string, { entry: HistoryEntry; index: number }> = {};
  #deletes = new DelayedDeletes(
    async (id, keepalive) => {
      if (this.last?.id === id) {
        this.last = null;
      }
      await account.deleteExport(id, keepalive);
      delete this.#removed[id];
    },
    (id, problem) => {
      this.#restore(id);
      this.#list.onError(errorMessage(problem));
    }
  );

  constructor(list: List) {
    this.#list = list;
  }

  // Sends a waiting delete when the page goes away, so it isn't lost.
  listen() {
    const leave = () => this.#deletes.flush(true);
    const hidden = () => {
      if (document.visibilityState === "hidden") {
        leave();
      }
    };
    addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      leave();
      removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
    };
  }

  remove = async (id: string) => {
    const entries = this.#list.get();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index === -1) {
      return;
    }
    const rows = [...document.querySelectorAll<HTMLElement>("[data-history-id]")];
    const at = rows.findIndex((row) => row.dataset.historyId === id);
    const neighbor = (rows[at + 1] ?? rows[at - 1])?.dataset.historyId;

    const entry = entries[index];
    this.#removed[id] = { entry, index };
    this.#list.set(entries.filter((item) => item.id !== id));
    this.#list.onChange?.(entry.tags, []);
    this.#deletes.schedule(id);
    this.last = entry;

    await tick();
    const next = neighbor ? deleteButton(neighbor) : null;
    if (next) {
      next.focus();
    } else {
      this.undoButton?.focus();
    }
  };

  undo = async () => {
    const id = this.#deletes.cancel();
    this.last = null;
    if (id === null || !this.#restore(id)) {
      return;
    }
    await tick();
    deleteButton(id)?.focus();
  };

  flush() {
    this.last = null;
    this.#deletes.flush();
  }

  // Clearing everything deletes this entry too, so don't send it twice.
  forget() {
    this.#deletes.cancel();
    this.#removed = {};
    this.last = null;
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

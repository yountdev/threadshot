import { restoreFocus } from "./focus";
import { tick } from "svelte";

import { account, errorMessage, type HistoryEntry } from "./account.svelte";
import { HistoryRemovalCore, type HistoryRemovalList } from "./historyRemovalCore";

const deleteButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-history-id="${CSS.escape(id)}"] [data-history-delete]`);

// Hides a history row right away and holds the delete back for a few
// seconds, so the toast can undo it. The thumbnail goes when the server
// deletes the entry, so it stays until then.
export class HistoryRemoval {
  // The entry the toast offers to bring back.
  last = $state<HistoryEntry | null>(null);
  undoButton = $state<HTMLButtonElement>();

  toast = $state<HTMLElement>();

  #core: HistoryRemovalCore;
  #lastNeighbor: string | undefined;

  constructor(list: HistoryRemovalList) {
    this.#core = new HistoryRemovalCore(list, {
      deleteExport: (id, keepalive) => account.deleteExport(id, keepalive),
      errorMessage,
      tick,
      onLastChange: (entry) => {
        this.last = entry;
      },
      findNeighborId: (id) => {
        const rows = [...document.querySelectorAll<HTMLElement>("[data-history-id]")];
        const at = rows.findIndex((row) => row.dataset.historyId === id);
        this.#lastNeighbor = (rows[at + 1] ?? rows[at - 1])?.dataset.historyId;
        return this.#lastNeighbor;
      },
      focusDeleteButton: (id) => {
        const button = deleteButton(id);
        if (!button) {
          return false;
        }
        button.focus();
        return true;
      },
      focusUndoButton: () => {
        this.undoButton?.focus();
      },
      listenPageLeave: (leave) => {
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
      },
    });
  }

  listen() {
    return this.#core.listen();
  }

  remove = (id: string) => this.#core.remove(id);
  undo = () => this.#core.undo();

  flush() {
    const hadFocus = this.toast?.contains(document.activeElement);
    const neighbor = this.#lastNeighbor;
    this.#lastNeighbor = undefined;
    this.#core.flush();
    if (hadFocus) {
      void restoreFocus([
        () => (neighbor ? deleteButton(neighbor) : null),
        () => document.querySelector<HTMLElement>("[data-history-delete]"),
        () => document.querySelector<HTMLElement>("#home-history, main h1"),
      ]);
    }
  }

  forget() {
    this.#core.forget();
  }
}

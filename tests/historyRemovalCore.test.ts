import assert from "node:assert/strict";
import { test } from "node:test";

import { AccountError, errorMessage, type HistoryEntry } from "../src/lib/accountCore.ts";
import { HistoryRemovalCore } from "../src/lib/historyRemovalCore.ts";

const makeEntry = (id: string, tags: string[] = []): HistoryEntry => ({
  id,
  createdAt: 1,
  platform: "x",
  sourceUrl: `https://x.com/user/status/${id}`,
  title: `Post ${id}`,
  kind: "png",
  kinds: ["png"],
  settings: null,
  hasThumbnail: false,
  pinnedAt: null,
  tags,
  share: null,
});

const setup = (options: { failDelete?: boolean } = {}) => {
  let entries = [makeEntry("a", ["news"]), makeEntry("b", ["tech"]), makeEntry("c")];
  const errors: string[] = [];
  const tagChanges: { before: string[]; after: string[] }[] = [];
  const deleted: [string, boolean][] = [];
  const focused: string[] = [];
  let undoFocused = 0;
  let lastSeen: HistoryEntry | null = null;
  let leaveCallback: (() => void) | null = null;
  let nextTimer = 0;
  const timers = new Map<number, () => void>();

  const removal = new HistoryRemovalCore(
    {
      get: () => entries,
      set: (next) => {
        entries = next;
      },
      onError: (message) => errors.push(message),
      onChange: (before, after) => tagChanges.push({ before, after }),
    },
    {
      deleteExport: async (id, keepalive) => {
        deleted.push([id, keepalive]);
        if (options.failDelete) {
          throw new AccountError("Could not delete export.", 500);
        }
      },
      errorMessage,
      tick: async () => {},
      onLastChange: (entry) => {
        lastSeen = entry;
      },
      findNeighborId: (id) => {
        const idx = entries.findIndex((item) => item.id === id);
        return (entries[idx + 1] ?? entries[idx - 1])?.id;
      },
      focusDeleteButton: (id) => {
        focused.push(id);
        return true;
      },
      focusUndoButton: () => {
        undoFocused++;
      },
      listenPageLeave: (leave) => {
        leaveCallback = leave;
        return () => {
          leave();
          leaveCallback = null;
        };
      },
      timers: {
        set: (run) => {
          timers.set(++nextTimer, run);
          return nextTimer;
        },
        clear: (handle) => {
          timers.delete(handle as number);
        },
      },
    }
  );

  const fireTimers = async () => {
    for (const [handle, run] of [...timers]) {
      timers.delete(handle);
      run();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  return {
    removal,
    getEntries: () => entries,
    getLastSeen: () => lastSeen,
    getLeave: () => leaveCallback,
    errors,
    tagChanges,
    deleted,
    focused,
    getUndoFocused: () => undoFocused,
    fireTimers,
  };
};

test("optimistically removes entry, focuses neighbor, and deletes on timer expiry", async () => {
  const { removal, getEntries, getLastSeen, deleted, focused, tagChanges, fireTimers } = setup();

  await removal.remove("b");
  assert.deepEqual(
    getEntries().map((item) => item.id),
    ["a", "c"]
  );
  assert.equal(removal.last?.id, "b");
  assert.equal(getLastSeen()?.id, "b");
  assert.deepEqual(focused, ["c"]);
  assert.deepEqual(tagChanges, [{ before: ["tech"], after: [] }]);
  assert.deepEqual(deleted, []);

  await fireTimers();
  assert.deepEqual(deleted, [["b", false]]);
  assert.equal(removal.last, null);
  assert.equal(getLastSeen(), null);
});

test("undo cancels pending delete, restores entry at original index, and refocuses it", async () => {
  const { removal, getEntries, deleted, focused, tagChanges, fireTimers } = setup();

  await removal.remove("b");
  await removal.undo();

  assert.deepEqual(
    getEntries().map((item) => item.id),
    ["a", "b", "c"]
  );
  assert.equal(removal.last, null);
  assert.deepEqual(focused, ["c", "b"]);
  assert.deepEqual(tagChanges, [
    { before: ["tech"], after: [] },
    { before: [], after: ["tech"] },
  ]);

  await fireTimers();
  assert.deepEqual(deleted, []);
});

test("server delete failure restores the removed entry and reports the error", async () => {
  const { removal, getEntries, errors, tagChanges, fireTimers } = setup({ failDelete: true });

  await removal.remove("a");
  assert.deepEqual(
    getEntries().map((item) => item.id),
    ["b", "c"]
  );

  await fireTimers();
  assert.deepEqual(
    getEntries().map((item) => item.id),
    ["a", "b", "c"]
  );
  assert.deepEqual(errors, ["Could not delete export."]);
  assert.deepEqual(tagChanges, [
    { before: ["news"], after: [] },
    { before: [], after: ["news"] },
  ]);
});

test("focuses undo button when the last remaining entry is removed", async () => {
  const { removal, getUndoFocused } = setup();
  await removal.remove("a");
  await removal.remove("b");
  await removal.remove("c");
  assert.equal(getUndoFocused(), 1);
});

test("hold/release, forget, and pagehide listen manage pending deletes", async () => {
  const { removal, deleted, getLeave, fireTimers } = setup();
  const stop = removal.listen();

  await removal.remove("a");
  removal.hold();
  await fireTimers();
  assert.deepEqual(deleted, []);

  removal.release();
  getLeave()?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deleted, [["a", true]]);

  await removal.remove("b");
  removal.forget();
  stop();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deleted, [["a", true]]);
});

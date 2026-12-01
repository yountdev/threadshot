import assert from "node:assert/strict";
import { test } from "node:test";

import { DelayedDeletes } from "../src/lib/delayedDeletes.ts";

const setup = (fail = false) => {
  const sent: [string, boolean][] = [];
  const errors: string[] = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  const deletes = new DelayedDeletes(
    async (id, keepalive) => {
      sent.push([id, keepalive]);
      if (fail) throw new Error("nope");
    },
    (id) => errors.push(id),
    6000,
    {
      set: (run) => {
        timers.set(++next, run);
        return next;
      },
      clear: (handle) => timers.delete(handle as number),
    }
  );
  const fire = () => {
    for (const [handle, run] of [...timers]) {
      timers.delete(handle);
      run();
    }
  };
  return { deletes, sent, errors, timers, fire };
};

test("a delete waits for the timer, then sends", () => {
  const { deletes, sent, fire } = setup();
  deletes.schedule("a");
  assert.equal(deletes.pendingId, "a");
  assert.deepEqual(sent, []);
  fire();
  assert.deepEqual(sent, [["a", false]]);
  assert.equal(deletes.pendingId, null);
});

test("undo cancels the delete and the timer", () => {
  const { deletes, sent, timers, fire } = setup();
  deletes.schedule("a");
  assert.equal(deletes.cancel(), "a");
  assert.equal(timers.size, 0);
  fire();
  assert.deepEqual(sent, []);
});

test("a second delete sends the first one right away", () => {
  const { deletes, sent, timers } = setup();
  deletes.schedule("a");
  deletes.schedule("b");
  assert.deepEqual(sent, [["a", false]]);
  assert.equal(deletes.pendingId, "b");
  assert.equal(timers.size, 1);
});

test("leaving the page sends the pending delete with keepalive", () => {
  const { deletes, sent, timers } = setup();
  deletes.schedule("a");
  deletes.flush(true);
  assert.deepEqual(sent, [["a", true]]);
  assert.equal(timers.size, 0);
  deletes.flush(true);
  assert.equal(sent.length, 1);
});

test("holding stops the clock until released", () => {
  const { deletes, sent, timers, fire } = setup();
  deletes.schedule("a");
  deletes.hold();
  assert.equal(timers.size, 0);
  fire();
  assert.deepEqual(sent, []);
  deletes.release();
  deletes.release();
  assert.equal(timers.size, 1);
  fire();
  assert.deepEqual(sent, [["a", false]]);
});

test("a failed delete is reported", async () => {
  const { deletes, errors, fire } = setup(true);
  deletes.schedule("a");
  fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ["a"]);
});

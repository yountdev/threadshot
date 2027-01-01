import assert from "node:assert/strict";
import { test } from "node:test";

import { DelayedDeletes } from "../src/lib/delayedDeletes.ts";

const setup = (fail = false) => {
  const sent: [string, boolean][] = [];
  const errors: string[] = [];
  const deletes = new DelayedDeletes(
    async (id, keepalive) => {
      sent.push([id, keepalive]);
      if (fail) throw new Error("nope");
    },
    (id) => errors.push(id)
  );
  return { deletes, sent, errors };
};

test("a scheduled delete stays pending until explicitly flushed", async () => {
  const { deletes, sent } = setup();
  deletes.schedule("a");
  assert.equal(deletes.pendingId, "a");
  assert.deepEqual(sent, []);

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(deletes.pendingId, "a");
  assert.deepEqual(sent, []);

  deletes.flush();
  assert.deepEqual(sent, [["a", false]]);
  assert.equal(deletes.pendingId, null);
});

test("undo cancels the pending delete", () => {
  const { deletes, sent } = setup();
  deletes.schedule("a");
  assert.equal(deletes.cancel(), "a");
  assert.equal(deletes.pendingId, null);
  deletes.flush();
  assert.deepEqual(sent, []);
});

test("a second delete sends the first one right away", () => {
  const { deletes, sent } = setup();
  deletes.schedule("a");
  deletes.schedule("b");
  assert.deepEqual(sent, [["a", false]]);
  assert.equal(deletes.pendingId, "b");
});

test("leaving the page sends the pending delete with keepalive", () => {
  const { deletes, sent } = setup();
  deletes.schedule("a");
  deletes.flush(true);
  assert.deepEqual(sent, [["a", true]]);
  assert.equal(deletes.pendingId, null);
  deletes.flush(true);
  assert.equal(sent.length, 1);
});

test("a failed delete is reported", async () => {
  const { deletes, errors } = setup(true);
  deletes.schedule("a");
  deletes.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ["a"]);
});

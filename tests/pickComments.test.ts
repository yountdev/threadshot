import assert from "node:assert/strict";
import { test } from "node:test";

import {
  countShownIds,
  keptTopLevel,
  moreLabel,
  pickEntries,
  togglePick,
  type PickNode,
} from "../src/lib/pickComments.ts";

const node = (id: string, children: PickNode<string>[] = []): PickNode<string> => ({
  id,
  item: id,
  children,
});

// a (a1 (a1x), a2), b, c (c1), d
const tree = [
  node("a", [node("a1", [node("a1x")]), node("a2")]),
  node("b"),
  node("c", [node("c1")]),
  node("d"),
];

const shape = (entries: ReturnType<typeof pickEntries<string>>): unknown[] =>
  entries.map((entry) =>
    entry.kind === "gap"
      ? `+${entry.count}`
      : { [entry.id + (entry.isKept ? "" : "?")]: shape(entry.replies) }
  );

test("starts from what the counts show", () => {
  const ids = countShownIds(tree, { topLevel: 2, replies: 1, depth: 1 });
  assert.deepEqual([...ids].sort(), ["a", "a1", "b"]);
  assert.deepEqual([...countShownIds(tree, { topLevel: 1, replies: 5, depth: 0 })], ["a"]);
});

test("collapses skipped runs into counted gaps", () => {
  const kept = new Set(["a", "a2", "d"]);
  assert.deepEqual(shape(pickEntries(tree, kept, false)), [
    { a: ["+2", { a2: [] }] },
    "+3",
    { "d": [] },
  ]);
});

test("shows everything with its state while choosing", () => {
  const kept = new Set(["b"]);
  assert.deepEqual(shape(pickEntries(tree, kept, true)), [
    { "a?": [{ "a1?": [{ "a1x?": [] }] }, { "a2?": [] }] },
    { b: [] },
    { "c?": [{ "c1?": [] }] },
    { "d?": [] },
  ]);
});

test("keeping a reply keeps what it answers, dropping drops what is under", () => {
  const kept = togglePick(tree, new Set(), "a1x");
  assert.deepEqual([...kept].sort(), ["a", "a1", "a1x"]);
  const dropped = togglePick(tree, kept, "a1");
  assert.deepEqual([...dropped], ["a"]);
  assert.deepEqual([...togglePick(tree, kept, "missing")].sort(), ["a", "a1", "a1x"]);
});

test("lists kept top-level items and labels gaps", () => {
  assert.deepEqual(keptTopLevel(tree, new Set(["c", "c1", "a1"])), ["c"]);
  assert.equal(moreLabel(1, "reply"), "… 1 more reply");
  assert.equal(moreLabel(12, "reply"), "… 12 more replies");
  assert.equal(moreLabel(3, "comment"), "… 3 more comments");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { appendEntries, hasTag, orderEntries, retally } from "../src/lib/historyList.ts";

const entry = (id: string, createdAt: number, pinnedAt: number | null = null, tags: string[] = []) => ({
  id,
  createdAt,
  pinnedAt,
  tags,
});

test("pinned entries come first, newest pin on top, then the rest newest first", () => {
  const ordered = orderEntries([entry("a", 1), entry("b", 5), entry("c", 2, 10), entry("d", 9, 20), entry("e", 3)]);
  assert.deepEqual(
    ordered.map((item) => item.id),
    ["d", "c", "b", "e", "a"]
  );
});

test("older pages skip entries already shown", () => {
  const shown = [entry("a", 5), entry("b", 4)];
  assert.deepEqual(
    appendEntries(shown, [entry("b", 4), entry("c", 3)]).map((item) => item.id),
    ["a", "b", "c"]
  );
});

test("tag counts follow one entry's change, and empty tags drop out", () => {
  const tags = [
    { name: "Memes", count: 2 },
    { name: "work", count: 1 },
  ];
  assert.deepEqual(retally(tags, ["work"], ["memes", "Later"]), [
    { name: "Later", count: 1 },
    { name: "Memes", count: 3 },
  ]);
  assert.equal(hasTag(entry("a", 1, null, ["Memes"]), "memes"), true);
});

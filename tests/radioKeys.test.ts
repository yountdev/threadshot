import assert from "node:assert/strict";
import { test } from "node:test";

import { radioKeyTarget, radioTabIndex } from "../src/lib/radioKeys.ts";

test("arrows move by one and wrap around", () => {
  assert.equal(radioKeyTarget("ArrowRight", 0, 3), 1);
  assert.equal(radioKeyTarget("ArrowDown", 2, 3), 0);
  assert.equal(radioKeyTarget("ArrowLeft", 0, 3), 2);
  assert.equal(radioKeyTarget("ArrowUp", 2, 3), 1);
});

test("Home and End jump to the ends", () => {
  assert.equal(radioKeyTarget("Home", 2, 4), 0);
  assert.equal(radioKeyTarget("End", 0, 4), 3);
});

test("other keys and empty groups are ignored", () => {
  assert.equal(radioKeyTarget("Tab", 0, 3), null);
  assert.equal(radioKeyTarget(" ", 0, 3), null);
  assert.equal(radioKeyTarget("ArrowRight", 0, 0), null);
});

test("only the checked radio is a tab stop, or the first when none is checked", () => {
  assert.deepEqual([0, 1, 2].map((i) => radioTabIndex(i, 1)), [-1, 0, -1]);
  assert.deepEqual([0, 1, 2].map((i) => radioTabIndex(i, -1)), [0, -1, -1]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { groupParagraphs, partFileName, partHeightLimit, partsNeeded } from "../src/lib/splitPost.ts";

test("a part is as tall as its frame holds at the card's own width", () => {
  // 4:5 frame, 32px padding around a 390px card: 454 x 567.5.
  assert.equal(partHeightLimit(390, 32, 4 / 5), 503);
  // A wide frame holds little, so parts keep a floor.
  assert.equal(partHeightLimit(390, 32, 16 / 9), 320);
  // No frame shape: a phone screen's height at full width.
  assert.equal(partHeightLimit(390, 32), 693);
});

test("as few parts as keep each within the budget", () => {
  assert.equal(partsNeeded([], 500), 0);
  assert.equal(partsNeeded([100, 200, 150], 500), 1);
  assert.equal(partsNeeded([300, 300, 300], 500), 3);
  assert.equal(partsNeeded([200, 200, 200, 200, 200], 500), 3);
  // A paragraph taller than the budget is a part of its own.
  assert.equal(partsNeeded([100, 900, 100], 500), 3);
});

test("paragraphs group into runs of close height, in order", () => {
  assert.deepEqual(groupParagraphs([100, 160, 110, 120], 2), [[0, 1], [2, 3]]);
  assert.deepEqual(groupParagraphs([90, 150, 160, 160], 3), [[0, 1], [2], [3]]);
});

test("there are never more parts than paragraphs", () => {
  assert.deepEqual(groupParagraphs([300, 200], 3), [[0], [1]]);
  assert.deepEqual(groupParagraphs([500], 3), [[0]]);
  assert.deepEqual(groupParagraphs([], 2), []);
});

test("part files are numbered from one", () => {
  assert.equal(partFileName("post-threadshot.png", 0), "post-threadshot-1.png");
  assert.equal(partFileName("threadshot", 2), "threadshot-3");
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { groupParagraphs, partFileName, splitPartCount } from "../src/lib/splitPost.ts";

test("only long posts split, into two or three parts", () => {
  assert.equal(splitPartCount(400), 1);
  assert.equal(splitPartCount(1200), 2);
  assert.equal(splitPartCount(2400), 3);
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

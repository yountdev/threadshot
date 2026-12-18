import assert from "node:assert/strict";
import { test } from "node:test";

import { shareScale } from "../src/lib/exportFile.ts";

test("shareScale keeps the usual scale when the image fits", () => {
  assert.equal(shareScale(454, 568, 1080 / 454), 1080 / 454);
});

test("shareScale shrinks a wide frame to the link limits", () => {
  const scale = shareScale(2471, 3089, 3);
  assert.ok(2471 * scale < 4096);
  assert.ok(3089 * scale < 16384);
  assert.ok(2471 * scale * 3089 * scale <= 16_777_216);
});

test("shareScale keeps a tall card under the height limit", () => {
  const scale = shareScale(390, 9000, 3);
  assert.ok(Math.ceil(9000 * scale) <= 16384);
});

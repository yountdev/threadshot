import assert from "node:assert/strict";
import { test } from "node:test";

import { canvasSafeScale, MAX_CANVAS_PIXELS, shareScale } from "../src/lib/exportFile.ts";
import { CARD_WIDTH, exportScale, FRAME_PRESETS, frameSize } from "../src/lib/frame.ts";

test("shareScale keeps the usual scale when the image fits", () => {
  assert.equal(shareScale(454, 568, 1080 / 454), 1080 / 454);
});

test("shareScale shrinks a wide frame to the link limits", () => {
  const scale = shareScale(2471, 3089, 3);
  assert.ok(2471 * scale < 4096);
  assert.ok(3089 * scale < 16384);
  assert.ok(2471 * scale * 3089 * scale <= MAX_CANVAS_PIXELS);
});

test("shareScale keeps a tall card under the height limit", () => {
  const scale = shareScale(390, 9000, 3);
  assert.ok(Math.ceil(9000 * scale) <= 16384);
});

test("canvasSafeScale keeps every height and preset pair within MAX_CANVAS_PIXELS", () => {
  let pairs = 0;
  for (const preset of FRAME_PRESETS) {
    for (let height = 100; height <= 2000; height += 50) {
      pairs++;
      const size = frameSize({ width: CARD_WIDTH, height }, 32, preset.ratio);
      const rawScale = exportScale(size.width, preset.pixels?.[0]);
      const safe = canvasSafeScale(size.width, size.height, rawScale);
      const outputPixels = Math.floor(size.width * safe) * Math.floor(size.height * safe);
      assert.ok(
        outputPixels <= MAX_CANVAS_PIXELS,
        `${preset.id} at h=${height}: ${size.width}x${size.height} @ ${safe} = ${outputPixels}px`
      );
    }
  }
  assert.ok(pairs >= 702);
});

test("canvasSafeScale leaves small frames untouched and guards zero dimensions", () => {
  assert.equal(canvasSafeScale(454, 568, 1080 / 454), 1080 / 454);
  assert.equal(canvasSafeScale(0, 568, 3), 3);
  assert.equal(canvasSafeScale(454, 0, 3), 3);
});

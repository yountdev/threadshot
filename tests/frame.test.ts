import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CARD_WIDTH,
  FRAME_SWATCHES,
  SOCIAL_PRESETS,
  exportScale,
  frameSize,
  isFrameSwatch,
} from "../src/lib/frame.ts";

const card = { width: 390, height: 600 };

test("fit to post only adds the padding", () => {
  assert.deepEqual(frameSize(card, 32), { width: 454, height: 664 });
});

test("a tall card in a wide frame grows the width", () => {
  const size = frameSize(card, 32, 16 / 9);
  assert.equal(size.height, 664);
  assert.ok(Math.abs(size.width / size.height - 16 / 9) < 0.01);
});

test("a short card in a tall frame grows the height", () => {
  const size = frameSize({ width: 390, height: 200 }, 32, 9 / 16);
  assert.equal(size.width, 454);
  assert.ok(size.height >= 264);
  assert.ok(Math.abs(size.width / size.height - 9 / 16) < 0.01);
});

test("the frame always leaves the padding", () => {
  for (const ratio of [0.5, 9 / 16, 0.75, 1, 4 / 3, 16 / 9, 1200 / 627]) {
    for (const height of [100, 333.3, 777.7, 2400]) {
      const size = frameSize({ width: 390, height }, 24, ratio);
      assert.ok(size.width >= 390 + 48);
      assert.ok(size.height >= height + 48);
    }
  }
});

test("export scale matches the network's width when sharp enough", () => {
  assert.equal(exportScale(454, 1080), 1080 / 454);
  assert.equal(exportScale(800, 1080), 3);
  assert.equal(exportScale(454), 3);
});

test("export scale never drops 1px on Math.floor for target preset widths", () => {
  // Previously underflowing width: 535 * (1080 / 535) = 1079.9999999999998
  const scale535 = exportScale(535, 1080);
  assert.equal(Math.floor(535 * scale535), 1080);

  for (const preset of SOCIAL_PRESETS) {
    const targetWidth = preset.pixels![0];
    for (let width = CARD_WIDTH; width <= Math.floor(targetWidth / 2); width++) {
      const scale = exportScale(width, targetWidth);
      assert.equal(
        Math.floor(width * scale),
        targetWidth,
        `${preset.id} width=${width} target=${targetWidth}`
      );
    }
  }
});

test("every frame swatch has a unique name and value", () => {
  const names = FRAME_SWATCHES.map((swatch) => swatch.name);
  const values = FRAME_SWATCHES.map((swatch) => swatch.value);
  assert.equal(new Set(names).size, names.length);
  assert.equal(new Set(values).size, values.length);
  assert.ok(names.every((name) => /^[A-Z][a-z]+$/.test(name)));
  assert.ok(isFrameSwatch("#1d9bf0"));
  assert.ok(!isFrameSwatch("#123456"));
});

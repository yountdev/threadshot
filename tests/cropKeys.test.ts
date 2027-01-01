import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cropKeyRect,
  cropPercent,
  cropPercentBounds,
  describeCrop,
  setCropPercent,
} from "../src/lib/cropKeys.ts";

const MIN = 0.05;
const box = { x: 0.2, y: 0.3, width: 0.5, height: 0.4 };

test("arrows move the crop by 1%", () => {
  assert.deepEqual(cropKeyRect(box, "ArrowRight", {}, MIN), { ...box, x: 0.21 });
  assert.deepEqual(cropKeyRect(box, "ArrowUp", {}, MIN), { ...box, y: 0.29 });
});

test("alt moves by 10%", () => {
  assert.deepEqual(cropKeyRect(box, "ArrowLeft", { alt: true }, MIN), { ...box, x: 0.1 });
});

test("moves stop at the picture's edges", () => {
  const edge = { x: 0.48, y: 0, width: 0.5, height: 0.4 };
  assert.equal(cropKeyRect(edge, "ArrowRight", { alt: true }, MIN)?.x, 0.5);
  assert.equal(cropKeyRect(edge, "ArrowUp", {}, MIN)?.y, 0);
});

test("a whole-picture crop can't move", () => {
  const whole = { x: 0, y: 0, width: 1, height: 1 };
  assert.deepEqual(cropKeyRect(whole, "ArrowRight", {}, MIN), whole);
});

test("shift resizes from the right and bottom edges", () => {
  assert.deepEqual(cropKeyRect(box, "ArrowRight", { shift: true }, MIN), {
    ...box,
    width: 0.51,
  });
  assert.deepEqual(cropKeyRect(box, "ArrowUp", { shift: true }, MIN), {
    ...box,
    height: 0.39,
  });
});

test("resizing keeps the crop inside the picture and above the minimum", () => {
  const small = { x: 0.9, y: 0.9, width: 0.06, height: 0.06 };
  const grown = cropKeyRect(small, "ArrowRight", { shift: true, alt: true }, MIN);
  assert.equal(grown?.width, 0.1);
  const shrunk = cropKeyRect(small, "ArrowUp", { shift: true, alt: true }, MIN);
  assert.equal(shrunk?.height, MIN);
});

test("other keys are ignored", () => {
  assert.equal(cropKeyRect(box, "Enter", {}, MIN), null);
});

test("the description uses pixels once the size is known", () => {
  assert.equal(
    describeCrop(box, { width: 1000, height: 500 }),
    "500 by 200 pixels, 200 from the left, 150 from the top"
  );
  assert.equal(
    describeCrop(box, { width: 0, height: 0 }),
    "50% wide, 40% tall, 20% from the left, 30% from the top"
  );
});

test("cropPercent rounds fractions to integer percentages", () => {
  assert.equal(cropPercent(0), 0);
  assert.equal(cropPercent(0.204), 20);
  assert.equal(cropPercent(0.206), 21);
  assert.equal(cropPercent(1), 100);
});

test("cropPercentBounds derives valid min and max percentages for each axis", () => {
  assert.deepEqual(cropPercentBounds(box, MIN), {
    minSize: 5,
    maxX: 50,
    maxY: 60,
    maxWidth: 80,
    maxHeight: 70,
  });
  assert.deepEqual(cropPercentBounds({ x: 0, y: 0, width: 1, height: 1 }, MIN), {
    minSize: 5,
    maxX: 0,
    maxY: 0,
    maxWidth: 100,
    maxHeight: 100,
  });
});

test("setCropPercent updates each axis and clamps to bounds and minSize", () => {
  assert.deepEqual(setCropPercent(box, "x", 35, MIN), { ...box, x: 0.35 });
  assert.deepEqual(setCropPercent(box, "y", 45, MIN), { ...box, y: 0.45 });
  assert.deepEqual(setCropPercent(box, "width", 65, MIN), { ...box, width: 0.65 });
  assert.deepEqual(setCropPercent(box, "height", 55, MIN), { ...box, height: 0.55 });

  // Clamps to edges and minimum size
  assert.equal(setCropPercent(box, "x", -10, MIN).x, 0);
  assert.equal(setCropPercent(box, "x", 90, MIN).x, 0.5);
  assert.equal(setCropPercent(box, "y", 90, MIN).y, 0.6);
  assert.equal(setCropPercent(box, "width", 1, MIN).width, MIN);
  assert.equal(setCropPercent(box, "width", 95, MIN).width, 0.8);
  assert.equal(setCropPercent(box, "height", 2, MIN).height, MIN);
  assert.equal(setCropPercent(box, "height", 99, MIN).height, 0.7);

  // Full-frame crop keeps x and y at 0 until width/height shrinks
  const whole = { x: 0, y: 0, width: 1, height: 1 };
  assert.equal(setCropPercent(whole, "x", 25, MIN).x, 0);
  assert.equal(setCropPercent(whole, "y", 25, MIN).y, 0);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { cropKeyRect, describeCrop } from "../src/lib/cropKeys.ts";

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

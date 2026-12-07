import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FIT_WIDTHS,
  autoCardSize,
  cardSize,
  nextFitStep,
  textLength,
} from "../src/lib/cardWidth.ts";

test("text length ignores tags and counts entities as one character", () => {
  assert.equal(textLength("<p>a &gt; b</p>\n<p>c</p>"), 7);
});

test("auto keeps short posts phone width", () => {
  assert.equal(autoCardSize(280), "narrow");
});

test("auto widens long posts in steps", () => {
  assert.equal(autoCardSize(700), "medium");
  assert.equal(autoCardSize(1500), "wide");
});

test("auto widens sooner in a landscape frame", () => {
  assert.equal(autoCardSize(300, 16 / 9), "medium");
  assert.equal(autoCardSize(600, 16 / 9), "wide");
  assert.equal(autoCardSize(600, 3 / 4), "medium");
});

test("a chosen width wins over auto", () => {
  assert.equal(cardSize("narrow", 5000), "narrow");
  assert.equal(cardSize("wide", 10), "wide");
});

test("a tall wide card widens to fill a portrait frame", () => {
  assert.equal(nextFitStep(0, 1540, 40, 3 / 4), 1);
  assert.equal(nextFitStep(1, 1283, 40, 3 / 4), 2);
  assert.equal(nextFitStep(2, 1100, 40, 3 / 4), 2);
});

test("a card that already fills its frame stays put", () => {
  assert.equal(nextFitStep(0, 700, 40, 3 / 4), 0);
});

test("fitting stops at the widest step", () => {
  assert.equal(nextFitStep(FIT_WIDTHS.length - 1, 5000, 40, 9 / 16), FIT_WIDTHS.length - 1);
});

test("a card that got short steps back down without bouncing", () => {
  assert.equal(nextFitStep(2, 500, 40, 3 / 4), 1);
  const settled = (step: number, height: number) =>
    nextFitStep(step, (height * FIT_WIDTHS[0]) / FIT_WIDTHS[step], 40, 3 / 4);
  for (let height = 400; height <= 4000; height += 25) {
    for (let step = 0; step < FIT_WIDTHS.length; step++) {
      const next = settled(step, height);
      if (next !== step) {
        assert.notEqual(settled(next, height), step, `bounced at ${height}`);
      }
    }
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { autoCardSize, cardSize, textLength } from "../src/lib/cardWidth.ts";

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

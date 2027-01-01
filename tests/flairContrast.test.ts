import assert from "node:assert/strict";
import { test } from "node:test";

import { flairTextColor } from "../src/lib/flairContrast.ts";

test("flairTextColor uses var(--ap-text) for transparent or empty backgrounds", () => {
  assert.equal(flairTextColor({ backgroundColor: "" }), "var(--ap-text)");
  assert.equal(flairTextColor({ backgroundColor: undefined }), "var(--ap-text)");
  assert.equal(flairTextColor({ backgroundColor: "transparent" }), "var(--ap-text)");
  assert.equal(
    flairTextColor({ backgroundColor: "transparent", textColor: "light" }),
    "var(--ap-text)",
  );
});

test("flairTextColor preserves explicit light and dark textColor values", () => {
  assert.equal(flairTextColor({ backgroundColor: "#ffffff", textColor: "light" }), "#ffffff");
  assert.equal(flairTextColor({ backgroundColor: "#000000", textColor: "dark" }), "#0a0a0a");
});

test("flairTextColor computes readable foreground from hex background when textColor is missing", () => {
  assert.equal(flairTextColor({ backgroundColor: "#0f1419" }), "#ffffff");
  assert.equal(flairTextColor({ backgroundColor: "#1e3a8a" }), "#ffffff");
  assert.equal(flairTextColor({ backgroundColor: "#111" }), "#ffffff");
  assert.equal(flairTextColor({ backgroundColor: "#f2f2f7" }), "#0a0a0a");
  assert.equal(flairTextColor({ backgroundColor: "#fde047" }), "#0a0a0a");
  assert.equal(flairTextColor({ backgroundColor: "#fff" }), "#0a0a0a");
});

test("flairTextColor falls back to #0a0a0a for non-hex background colors", () => {
  assert.equal(flairTextColor({ backgroundColor: "rebeccapurple" }), "#0a0a0a");
  assert.equal(flairTextColor({ backgroundColor: "#12345" }), "#0a0a0a");
});

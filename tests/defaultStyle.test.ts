import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultStyleSummary } from "../src/lib/defaultStyle.ts";
import { savedStylePreset } from "../src/lib/stylePresets.ts";

test("no saved defaults reads as Classic", () => {
  assert.deepEqual(defaultStyleSummary(null), { name: "Classic", isCustom: false });
  assert.deepEqual(defaultStyleSummary({}), { name: "Classic", isCustom: false });
});

test("defaults that match a style use its name, saved styles first", () => {
  assert.deepEqual(defaultStyleSummary({ theme: "dark" }), { name: "Dark", isCustom: true });
  const mine = savedStylePreset("1", "Night owl", { theme: "dark" });
  assert.deepEqual(defaultStyleSummary({ theme: "dark" }, [mine]), { name: "Night owl", isCustom: true });
});

test("other defaults are described", () => {
  const summary = defaultStyleSummary({ theme: "dark", showDate: false, timeDisplay: "full" });
  assert.equal(summary.isCustom, true);
  assert.match(summary.name, /^Dark card, No frame$/);
});

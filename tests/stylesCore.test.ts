import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanStyleName, STYLE_NAME_MAX, styleWriteDay, toStyle } from "../src/server/stylesCore.ts";

test("style names are trimmed, collapsed and capped", () => {
  assert.equal(cleanStyleName("  Dark   story "), "Dark story");
  assert.equal(cleanStyleName("Tab\u0007bell"), "Tabbell");
  assert.equal(cleanStyleName("x".repeat(STYLE_NAME_MAX)), "x".repeat(STYLE_NAME_MAX));
  assert.equal(cleanStyleName("x".repeat(STYLE_NAME_MAX + 1)), null);
  assert.equal(cleanStyleName("   "), null);
  assert.equal(cleanStyleName(42), null);
});

test("a style row becomes the API shape", () => {
  const row = { id: "a", name: "Dark", settings: '{"theme":"dark"}', created_at: 1, updated_at: 2 };
  assert.deepEqual(toStyle(row), {
    id: "a",
    name: "Dark",
    settings: { theme: "dark" },
    createdAt: 1,
    updatedAt: 2,
  });
  assert.deepEqual(toStyle({ ...row, settings: "not json" }).settings, {});
});

test("writes count toward the UTC day", () => {
  const day = Date.UTC(2026, 11, 1);
  assert.equal(styleWriteDay(day), styleWriteDay(day + 86_399_999));
  assert.equal(styleWriteDay(day + 86_400_000), styleWriteDay(day) + 1);
});

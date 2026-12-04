import assert from "node:assert/strict";
import { test } from "node:test";

import { startOfUtcDay, utcDay } from "../src/lib/time.ts";

test("the daily cap starts over at midnight UTC", () => {
  assert.equal(startOfUtcDay(Date.UTC(2026, 11, 1, 0, 34)), Date.UTC(2026, 11, 1));
});

test("writes count toward the UTC day", () => {
  const day = Date.UTC(2026, 11, 1);
  assert.equal(utcDay(day), utcDay(day + 86_399_999));
  assert.equal(utcDay(day + 86_400_000), utcDay(day) + 1);
});

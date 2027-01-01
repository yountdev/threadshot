import assert from "node:assert/strict";
import { test } from "node:test";

import { isUserIcons, sanitizeUserIcons } from "../src/lib/redditData.ts";

test("sanitizeUserIcons keeps valid https URLs and drops empty or non-HTTPS entries", () => {
  const mixed = {
    t2_valid: "https://styles.redditmedia.com/valid.png",
    t2_query: "https://www.redditstatic.com/avatars/avatar.png?width=256&s=abc",
    t2_empty: "",
    t2_http: "http://styles.redditmedia.com/insecure.png",
    t2_js: "javascript:alert(1)",
    t2_null: null,
    t2_num: 42,
    t2_obj: { url: "https://styles.redditmedia.com/nested.png" },
  };

  assert.equal(isUserIcons(mixed), false);
  assert.deepEqual(sanitizeUserIcons(mixed), {
    t2_valid: "https://styles.redditmedia.com/valid.png",
    t2_query: "https://www.redditstatic.com/avatars/avatar.png?width=256&s=abc",
  });
});

test("sanitizeUserIcons preserves a map of valid https URLs", () => {
  const valid = {
    t2_one: "https://styles.redditmedia.com/one.png",
    t2_two: "https://styles.redditmedia.com/two.png",
  };

  assert.equal(isUserIcons(valid), true);
  assert.deepEqual(sanitizeUserIcons(valid), valid);
});

test("sanitizeUserIcons returns an empty object for non-object or invalid inputs", () => {
  for (const invalid of [
    null,
    undefined,
    [],
    ["https://styles.redditmedia.com/one.png"],
    "https://styles.redditmedia.com/one.png",
    123,
    true,
  ]) {
    assert.deepEqual(sanitizeUserIcons(invalid), {});
  }
});

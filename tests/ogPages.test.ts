import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { OG_PAGES, ogSlug } from "../src/lib/ogPages.ts";

test("ogSlug flattens a path", () => {
  assert.equal(ogSlug("/docs/express-mode"), "docs-express-mode");
  assert.equal(ogSlug("/privacy/"), "privacy");
});

test("every OG page has a built image", () => {
  for (const path of Object.keys(OG_PAGES)) {
    assert.ok(existsSync(new URL(`../public/og/${ogSlug(path)}.png`, import.meta.url)), path);
  }
});

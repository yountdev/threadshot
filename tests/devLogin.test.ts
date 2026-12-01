import assert from "node:assert/strict";
import { test } from "node:test";

import { bearerToken, devLoginAllowed, isPreviewBuild } from "../src/server/devLoginCore.ts";

const SECRET = "a".repeat(40);

test("only a CI build of a non-main branch is a preview build", () => {
  assert.equal(isPreviewBuild("dev"), true);
  assert.equal(isPreviewBuild("main"), false);
  assert.equal(isPreviewBuild(undefined), false);
  assert.equal(isPreviewBuild(""), false);
});

test("the bearer token is read from the Authorization header", () => {
  assert.equal(bearerToken(`Bearer ${SECRET}`), SECRET);
  assert.equal(bearerToken(SECRET), null);
  assert.equal(bearerToken(null), null);
});

test("dev login needs the exact secret on a non-production host", () => {
  const ok = { secret: SECRET, provided: SECRET, hostname: "dev.threadshot.app" };
  assert.equal(devLoginAllowed(ok), true);
  assert.equal(devLoginAllowed({ ...ok, hostname: "localhost" }), true);
  assert.equal(devLoginAllowed({ ...ok, hostname: "threadshot.app" }), false);
  assert.equal(devLoginAllowed({ ...ok, hostname: "THREADSHOT.APP" }), false);
  assert.equal(devLoginAllowed({ ...ok, provided: `${SECRET}b` }), false);
  assert.equal(devLoginAllowed({ ...ok, provided: null }), false);
  assert.equal(devLoginAllowed({ ...ok, secret: undefined }), false);
  assert.equal(devLoginAllowed({ ...ok, secret: "short", provided: "short" }), false);
});

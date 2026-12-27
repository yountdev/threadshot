import assert from "node:assert/strict";
import { test } from "node:test";

import type { QuotaStore } from "../src/server/exportQuota.ts";
import { isSameOrigin, isSameOriginGet, isSameOriginRequest } from "../src/server/sameOrigin.ts";
import type { CleanupCursor } from "../src/server/thumbnailCleanup.ts";

// Compile-time check that Cloudflare.Env["LIMITS"] is strictly typed as
// KVNamespace rather than degrading to `any`.
type IsAny<T> = 0 extends 1 & T ? true : false;
const limitsIsAny: IsAny<Cloudflare.Env["LIMITS"]> = false;
const assertQuotaStoreAssignable = (kv: Cloudflare.Env["LIMITS"]): QuotaStore => kv;
const assertCleanupCursorAssignable = (kv: Cloudflare.Env["LIMITS"]): CleanupCursor => kv;

const url = new URL("https://threadshot.app/api/reddit");

const requestOf = (headers: HeadersInit = {}, method = "GET") =>
  new Request(url, { method, headers });

test("isSameOrigin allows the page's own Origin and refuses a missing or foreign one", () => {
  assert.equal(limitsIsAny, false);
  assert.equal(typeof assertQuotaStoreAssignable, "function");
  assert.equal(typeof assertCleanupCursorAssignable, "function");

  assert.equal(isSameOrigin(requestOf({ origin: "https://threadshot.app" }), url), true);
  assert.equal(isSameOrigin(requestOf({ origin: "https://evil.example" }), url), false);
  assert.equal(isSameOrigin(requestOf({ origin: "https://sub.threadshot.app" }), url), false);
  assert.equal(isSameOrigin(requestOf(), url), false);
});

test("isSameOriginGet enforces strict same-origin and blocks same-site and cross-site", () => {
  assert.equal(isSameOriginGet(requestOf({ "sec-fetch-site": "same-origin" }), url), true);
  assert.equal(isSameOriginGet(requestOf({ "sec-fetch-site": "cross-site" }), url), false);
  assert.equal(isSameOriginGet(requestOf({ "sec-fetch-site": "same-site" }), url), false);
  assert.equal(
    isSameOriginGet(
      requestOf({ "sec-fetch-site": "same-site", origin: "https://threadshot.app" }),
      url
    ),
    false
  );
  assert.equal(isSameOriginGet(requestOf({ origin: "https://threadshot.app" }), url), true);
  assert.equal(
    isSameOriginGet(requestOf({ referer: "https://threadshot.app/generate" }), url),
    true
  );
  assert.equal(
    isSameOriginGet(requestOf({ referer: "https://sub.threadshot.app/generate" }), url),
    false
  );
  assert.equal(isSameOriginGet(requestOf({ referer: "not a valid url" }), url), false);
  assert.equal(isSameOriginGet(requestOf(), url), false);
});

test("isSameOriginRequest requires Origin for state-changing methods and allows same-origin GET", () => {
  assert.equal(
    isSameOriginRequest(requestOf({ "sec-fetch-site": "same-origin" }, "GET"), url),
    true
  );
  assert.equal(
    isSameOriginRequest(requestOf({ "sec-fetch-site": "same-origin" }, "POST"), url),
    false
  );
  assert.equal(
    isSameOriginRequest(requestOf({ origin: "https://threadshot.app" }, "POST"), url),
    true
  );
  assert.equal(
    isSameOriginRequest(requestOf({ origin: "https://threadshot.app" }, "PATCH"), url),
    true
  );
  assert.equal(
    isSameOriginRequest(requestOf({ origin: "https://evil.example" }, "DELETE"), url),
    false
  );
});

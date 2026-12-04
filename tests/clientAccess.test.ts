import assert from "node:assert/strict";
import { test } from "node:test";

import { isAllowedClient } from "../src/server/clientAccess.ts";

const url = new URL("https://threadshot.app/api/x");

const requestOf = (headers: Record<string, string>) =>
  new Request(url, { headers });

test("allows same-origin and same-site Sec-Fetch-Site", () => {
  assert.equal(
    isAllowedClient(requestOf({ "sec-fetch-site": "same-origin" }), url),
    true
  );
  assert.equal(
    isAllowedClient(requestOf({ "sec-fetch-site": "same-site" }), url),
    true
  );
});

test("allows a matching Origin when Sec-Fetch-Site is absent", () => {
  assert.equal(
    isAllowedClient(requestOf({ origin: "https://threadshot.app" }), url),
    true
  );
});

test("refuses cross-site Sec-Fetch-Site even with a matching Origin", () => {
  assert.equal(
    isAllowedClient(
      requestOf({
        "sec-fetch-site": "cross-site",
        origin: "https://threadshot.app",
      }),
      url
    ),
    false
  );
});

test("refuses scrapers that send neither same-origin signal", () => {
  assert.equal(isAllowedClient(requestOf({}), url), false);
  assert.equal(
    isAllowedClient(requestOf({ origin: "https://evil.example" }), url),
    false
  );
  assert.equal(
    isAllowedClient(requestOf({ "sec-fetch-site": "none" }), url),
    false
  );
});

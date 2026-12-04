import assert from "node:assert/strict";
import { test } from "node:test";

import { extensionBrowserFor, optionsFor } from "../src/lib/device.ts";

test("the Extension option matches the browser", () => {
  const cases: [string, string][] = [
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15", "safari"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1", "safari"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36", "chrome"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0", "edge"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0", "firefox"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/140.0 Chrome/140.0 Safari/537.36", "chrome"],
  ];
  for (const [userAgent, browser] of cases) {
    assert.equal(extensionBrowserFor(userAgent), browser, userAgent);
  }
});

test("every extension is offered, this browser's in place of the generic one", () => {
  assert.deepEqual(optionsFor("mac-safari", "safari"), ["safari", "bookmark", "shortcut", "chrome", "firefox"]);
  assert.deepEqual(optionsFor("desktop", "chrome"), ["bookmark", "chrome", "shortcut", "safari", "firefox"]);
  assert.deepEqual(optionsFor("desktop", "edge"), ["bookmark", "edge", "shortcut", "safari", "chrome", "firefox"]);
  assert.deepEqual(optionsFor("ios", "safari"), ["shortcut", "safari", "bookmark", "chrome", "firefox"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bearerKey,
  expressStyle,
  expressTarget,
  renderUrl,
  THREAD_PREFIX,
} from "../src/server/expressCore.ts";
import { encodeStyle } from "../src/lib/styleCode.ts";

test("a link anywhere in the shared text opens its post", () => {
  assert.deepEqual(expressTarget("Look https://x.com/someone/status/123?s=20 wow"), {
    path: "/generate?x=123",
  });
  assert.deepEqual(expressTarget("https://news.ycombinator.com/item?id=42"), {
    path: "/generate?hn=42",
  });
});

test("a Reddit link alone is sent back to Safari", () => {
  const result = expressTarget("https://www.reddit.com/r/pics/comments/abc/title/");
  assert.ok("error" in result && result.error.includes("Safari"));
});

test("a thread read in Safari goes in the fragment", () => {
  assert.deepEqual(expressTarget(`${THREAD_PREFIX}H4sI_abc-123`), {
    path: "/generate?from=reddit#t=H4sI_abc-123",
  });
  assert.ok("error" in expressTarget(`https://example.com/?next=${THREAD_PREFIX}H4sI_abc-123`));
  assert.ok("error" in expressTarget(`${THREAD_PREFIX}not base64!`));
  assert.ok("error" in expressTarget(THREAD_PREFIX));
});

test("text without a post is refused", () => {
  assert.ok("error" in expressTarget("hello"));
  assert.ok("error" in expressTarget(""));
});

test("a style may be empty, a code or a whole style link", () => {
  const code = encodeStyle({ theme: "dark" });
  assert.deepEqual(expressStyle(""), { code: null });
  assert.deepEqual(expressStyle(` ${code} `), { code });
  assert.deepEqual(expressStyle(`https://threadshot.app/style/${code}`), { code });
  assert.ok("error" in expressStyle("not a style"));
});

test("the render page keeps the thread fragment last", () => {
  assert.equal(
    renderUrl("https://threadshot.app", "/generate?from=reddit#t=abc", "1e30"),
    "https://threadshot.app/generate?from=reddit&render=1&style=1e30#t=abc"
  );
  assert.equal(
    renderUrl("https://threadshot.app", "/generate?x=1", null),
    "https://threadshot.app/generate?x=1&render=1"
  );
});

test("only a shortcut key is read from the header", () => {
  assert.equal(bearerKey("Bearer tsk_abc"), "tsk_abc");
  assert.equal(bearerKey("Bearer "), null);
  assert.equal(bearerKey("Bearer something-else"), null);
  assert.equal(bearerKey(null), null);
});

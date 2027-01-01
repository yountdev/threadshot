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

test("known and unlisted public Mastodon-compatible post links are accepted", () => {
  assert.deepEqual(
    expressTarget("https://mastodon.social/@Gargron/117705421795665436"),
    { path: "/generate?mastodon=mastodon.social%2F117705421795665436" }
  );
  assert.deepEqual(
    expressTarget("Look https://social.tchncs.de/@user/123456789."),
    { path: "/generate?mastodon=social.tchncs.de%2F123456789" }
  );
  assert.deepEqual(
    expressTarget("https://gts.fediverse.org/@alice/statuses/01HABC123"),
    { path: "/generate?mastodon=gts.fediverse.org%2F01HABC123" }
  );
  assert.deepEqual(
    expressTarget("https://pleroma.fediverse.org/notice/AbC123xyz"),
    { path: "/generate?mastodon=pleroma.fediverse.org%2FAbC123xyz" }
  );
  assert.deepEqual(
    expressTarget("https://akkoma.fediverse.org/users/alice/statuses/AkK0m4"),
    { path: "/generate?mastodon=akkoma.fediverse.org%2FAkK0m4" }
  );
  assert.deepEqual(
    expressTarget("https://social.tchncs.de/@user/123 https://x.com/jack/status/20"),
    { path: "/generate?x=20" }
  );
});

test("non-public, malformed, ownHost, and non-post Mastodon-shaped links are refused", () => {
  for (const link of [
    "https://127.0.0.1/@user/123",
    "https://[::1]/@user/123",
    "https://localhost/@user/123",
    "https://router.local/@user/123",
    "https://db.internal/@user/123",
    "https://threadshot.app/@user/123",
    "https://preview.workers.dev/@user/123",
    "https://social.tchncs.de:8443/@user/123",
    "http://social.tchncs.de/@user/123",
    "https://u:p@social.tchncs.de/@user/123",
    "https://social.tchncs.de/@user",
    "https://social.tchncs.de/about",
  ]) {
    assert.ok("error" in expressTarget(link), link);
  }
  assert.ok("error" in expressTarget("https://preview.customdomain.org/@user/123", "preview.customdomain.org"));
  assert.ok(
    "error" in expressTarget("https://sub.preview.customdomain.org/@user/123", "preview.customdomain.org:443")
  );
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

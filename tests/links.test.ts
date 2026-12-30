import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import {
  editorTargetFor,
  editorTargetInText,
  xStatusRedirectPath,
} from "../src/lib/links.ts";

const path = (link: string, ownHost?: string) =>
  editorTargetFor(new URL(link), ownHost)?.path ?? null;

test("X post links on every X host", () => {
  for (const link of [
    "https://x.com/jack/status/20",
    "https://twitter.com/jack/status/20?s=46&t=abc",
    "https://mobile.twitter.com/jack/status/20/photo/1",
    "https://x.com/i/status/20",
    "https://twitter.com/i/web/status/20",
    "https://fxtwitter.com/jack/statuses/20",
  ]) {
    assert.equal(path(link), "/generate?x=20", link);
  }
});

test("X links with the host swapped for this site", () => {
  for (const link of [
    "https://threadshot.app/jack/status/20",
    "https://dev.threadshot.app/jack/status/20",
    "https://threadshot.app/i/status/20",
    "https://threadshot.app/i/web/status/20",
    "https://threadshot.app/i/web/status/20/photo/1?s=46",
    "https://threadshot.app/jack/statuses/20",
    "https://threadshot.app/jack/statuses/20/video/1",
    "https://threadshot.app/i/statuses/20",
    "https://threadshot.app/i/web/statuses/20",
    "https://threadshot.app/i/web/statuses/20/photo/1?t=abc",
  ]) {
    assert.equal(path(link), "/generate?x=20", link);
  }
  assert.equal(path("http://localhost:4321/jack/status/20", "localhost:4321"), "/generate?x=20");
  assert.equal(path("http://localhost:4321/i/web/status/20", "localhost:4321"), "/generate?x=20");
  assert.equal(path("https://example.com/jack/status/20"), null);
  assert.equal(path("https://threadshot.app/jack/status/notanid"), null);
  assert.equal(path("https://threadshot.app/i/web/status/12345678901234567890123456"), null);
});

test("xStatusRedirectPath validates all X status path variants", () => {
  for (const pathname of [
    "/jack/status/20",
    "/jack/status/20/",
    "/jack/status/20/photo/1",
    "/i/status/20",
    "/i/web/status/20",
    "/i/web/status/20/photo/1",
    "/jack/statuses/20",
    "/jack/statuses/20/video/1",
    "/i/statuses/20",
    "/i/web/statuses/20",
    "/i/web/statuses/20/photo/1",
  ]) {
    assert.equal(xStatusRedirectPath(pathname), "/generate?x=20", pathname);
  }

  for (const invalidPath of [
    "/jack/status/abc",
    "/jack/status/",
    "/jack/status/20abc",
    "/jack/status/12345678901234567890123456",
    "/i/web/status/notanid",
    "/i/web/statuses/12345678901234567890123456",
    "/bad-user/status/20",
    "/bad-user/statuses/20",
    "/i/other/status/20",
    "/home",
  ]) {
    assert.equal(xStatusRedirectPath(invalidPath), null, invalidPath);
  }
});

test("Astro route files exist for all X status host-swap variants", () => {
  for (const route of [
    "../src/pages/[user]/status/[id]/[...rest].astro",
    "../src/pages/[user]/statuses/[id]/[...rest].astro",
    "../src/pages/i/web/status/[id]/[...rest].astro",
    "../src/pages/i/web/statuses/[id]/[...rest].astro",
  ]) {
    assert.equal(existsSync(new URL(route, import.meta.url)), true, route);
  }
});

test("Reddit post and share links", () => {
  assert.equal(
    path("https://www.reddit.com/r/woodworking/comments/abc/title/def/"),
    "/generate?sub=woodworking&postId=abc&commentId=def"
  );
  assert.equal(
    path("https://www.reddit.com/r/woodworking/s/Xy12"),
    "/generate?sub=woodworking&share=Xy12"
  );
});

test("other links are not posts", () => {
  assert.equal(path("https://x.com/home"), null);
  assert.equal(path("https://x.com/jack"), null);
  assert.equal(path("https://www.reddit.com/r/woodworking/"), null);
});

test("finds the post link in shared text, ignoring trailing punctuation", () => {
  assert.equal(
    editorTargetInText("Look at this: https://x.com/jack/status/20.")?.path,
    "/generate?x=20"
  );
  assert.equal(
    editorTargetInText("(https://x.com/jack/status/20)")?.path,
    "/generate?x=20"
  );
  assert.equal(
    editorTargetInText("https://example.com then https://x.com/a/status/7")?.path,
    "/generate?x=7"
  );
  assert.equal(editorTargetInText("no links here"), null);
});

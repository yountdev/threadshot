import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import {
  BSKY_ACTOR,
  BSKY_RKEY,
  bskyRefFrom,
  xStatusRedirectPath,
  editorTargetFor,
  editorTargetInText,
  mastodonTargetInText,
} from "../src/lib/links.ts";
import {
  BSKY_ACTOR as SERVER_BSKY_ACTOR,
  BSKY_RKEY as SERVER_BSKY_RKEY,
} from "../src/server/bsky.ts";

const path = (link: string, ownHost?: string) =>
  editorTargetFor(new URL(link), ownHost)?.path ?? null;

test("X post links on every X host", () => {
  for (const link of [
    "https://x.com/jack/status/20",
    "https://twitter.com/jack/status/20?s=46&t=abc",
    "https://mobile.twitter.com/jack/status/20/photo/1",
    "https://m.twitter.com/jack/status/20",
    "https://m.x.com/jack/status/20",
    "https://x.com/i/status/20",
    "https://twitter.com/i/web/status/20",
    "https://x.com/i/communities/123456789/status/20",
    "https://x.com/i/communities/123456789/status/20/photo/1",
    "https://x.com/jack/Status/20",
    "https://x.com/I/Web/STATUS/20",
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

test("Hacker News item links accept /item and /item/", () => {
  assert.equal(path("https://news.ycombinator.com/item?id=8863"), "/generate?hn=8863");
  assert.equal(path("https://news.ycombinator.com/item/?id=8863"), "/generate?hn=8863");
  assert.equal(path("https://news.ycombinator.com/item/?id=8863&p=2"), "/generate?hn=8863");
  assert.equal(path("https://news.ycombinator.com/item/extra?id=8863"), null);
});

test("Bluesky links accept percent-encoded DIDs and post subpaths", () => {
  assert.equal(
    bskyRefFrom(
      new URL("https://bsky.app/profile/did%3Aplc%3Aewvi7nxzyoun6zhxrhs64oiz/post/3kxyz")
    ),
    "did:plc:ewvi7nxzyoun6zhxrhs64oiz/3kxyz"
  );
  assert.equal(
    bskyRefFrom(
      new URL("https://bsky.app/profile/did%3aweb%3aalice.example.com/post/3kxyz")
    ),
    "did:web:alice.example.com/3kxyz"
  );
  for (const subpath of ["quotes", "liked-by", "reposted-by"]) {
    assert.equal(
      bskyRefFrom(
        new URL(`https://bsky.app/profile/alice.bsky.social/post/3kxyz/${subpath}`)
      ),
      "alice.bsky.social/3kxyz",
      subpath
    );
  }
  assert.equal(
    bskyRefFrom(new URL("https://bsky.app/profile/did%ZZplc%3Aabc/post/3kxyz")),
    null
  );
  assert.equal(
    bskyRefFrom(new URL("https://bsky.app/profile/alice.bsky.social%2Ffoo/post/3kxyz")),
    null
  );
});

test("Bluesky actor and rkey validation matches the API on invalid handles and lengths", () => {
  assert.equal(BSKY_ACTOR, SERVER_BSKY_ACTOR);
  assert.equal(BSKY_RKEY, SERVER_BSKY_RKEY);

  const label63 = "a".repeat(63);
  const label64 = "a".repeat(64);
  const did200 = `did:plc:${"a".repeat(200)}`;
  const did201 = `did:plc:${"a".repeat(201)}`;
  const elevenLabels = "a.b.c.d.e.f.g.h.i.j.k";
  const twelveLabels = "a.b.c.d.e.f.g.h.i.j.k.l";

  const cases: { segment: string; valid: boolean }[] = [
    { segment: "alice.bsky.social", valid: true },
    { segment: `${label63}.example`, valid: true },
    { segment: elevenLabels, valid: true },
    { segment: did200, valid: true },
    { segment: encodeURIComponent(did200), valid: true },
    { segment: "alice_test.example", valid: false },
    { segment: "alice.bsky_social", valid: false },
    { segment: "alice", valid: false },
    { segment: `${label64}.example`, valid: false },
    { segment: `alice.${label64}`, valid: false },
    { segment: twelveLabels, valid: false },
    { segment: did201, valid: false },
    { segment: encodeURIComponent(did201), valid: false },
  ];

  for (const { segment, valid } of cases) {
    const decoded = decodeURIComponent(segment).toLowerCase();
    assert.equal(SERVER_BSKY_ACTOR.test(decoded), valid, `server actor: ${segment}`);
    const ref = bskyRefFrom(new URL(`https://bsky.app/profile/${segment}/post/3kxyz`));
    assert.equal(ref, valid ? `${decoded}/3kxyz` : null, `client actor: ${segment}`);
  }

  assert.equal(
    editorTargetInText("https://bsky.app/profile/alice_test.example/post/3kxyz"),
    null
  );
  assert.equal(
    bskyRefFrom(new URL(`https://bsky.app/profile/alice.bsky.social/post/${"a".repeat(64)}`)),
    `alice.bsky.social/${"a".repeat(64)}`
  );
  assert.equal(
    bskyRefFrom(new URL(`https://bsky.app/profile/alice.bsky.social/post/${"a".repeat(65)}`)),
    null
  );
});

test("Reddit post, profile, share, and redd.it shortlinks", () => {
  assert.equal(
    path("https://www.reddit.com/r/woodworking/comments/abc/title/def/"),
    "/generate?sub=woodworking&postId=abc&commentId=def"
  );
  assert.equal(
    path("https://www.reddit.com/r/woodworking/s/Xy12"),
    "/generate?sub=woodworking&share=Xy12"
  );
  assert.equal(
    path("https://www.reddit.com/u/alice/comments/abc123/my_post/"),
    "/generate?sub=u_alice&postId=abc123"
  );
  assert.equal(
    path("https://old.reddit.com/user/alice-1/comments/abc123/my_post/def456/"),
    "/generate?sub=u_alice-1&postId=abc123&commentId=def456"
  );
  assert.equal(path("https://redd.it/abc123"), "/generate?postId=abc123");
  assert.equal(path("https://www.redd.it/abc123/"), "/generate?postId=abc123");
  assert.equal(path("https://i.redd.it/abc123.jpg"), null);
  assert.equal(path("https://v.redd.it/abc123"), null);
  assert.equal(path("https://redd.it/"), null);
  assert.equal(path("https://redd.it/abc123/extra"), null);
});

test("other links are not posts", () => {
  assert.equal(path("https://x.com/home"), null);
  assert.equal(path("https://x.com/jack"), null);
  assert.equal(path("https://x.com/i/communities/123456789"), null);
  assert.equal(path("https://www.reddit.com/r/woodworking/"), null);
  assert.equal(path("https://www.reddit.com/u/alice/"), null);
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

test("finds scheme-less post links across platforms", () => {
  assert.deepEqual(editorTargetInText("x.com/jack/status/20"), {
    platform: "x",
    path: "/generate?x=20",
  });
  assert.deepEqual(editorTargetInText("see m.twitter.com/jack/status/20."), {
    platform: "x",
    path: "/generate?x=20",
  });
  assert.deepEqual(editorTargetInText("(x.com/i/communities/123/status/20)"), {
    platform: "x",
    path: "/generate?x=20",
  });
  assert.deepEqual(editorTargetInText("news.ycombinator.com/item/?id=8863"), {
    platform: "hn",
    path: "/generate?hn=8863",
  });
  assert.deepEqual(
    editorTargetInText("bsky.app/profile/did%3Aplc%3Aabc/post/3kxyz/quotes"),
    {
      platform: "bsky",
      path: "/generate?bsky=did%3Aplc%3Aabc%2F3kxyz",
    }
  );
  assert.deepEqual(editorTargetInText("reddit.com/u/alice/comments/abc123/title/"), {
    platform: "reddit",
    path: "/generate?sub=u_alice&postId=abc123",
  });
  assert.deepEqual(editorTargetInText("check out redd.it/abc123!"), {
    platform: "reddit",
    path: "/generate?postId=abc123",
  });
  assert.deepEqual(editorTargetInText("mastodon.social/@alice/12345"), {
    platform: "mastodon",
    path: "/generate?mastodon=mastodon.social%2F12345",
  });
  assert.deepEqual(mastodonTargetInText("custom.social/@bob/999"), {
    platform: "mastodon",
    path: "/generate?mastodon=custom.social%2F999",
  });
});

test("does not false-positive on plain slash-separated text, emails, or non-HTTP schemes", () => {
  for (const text of [
    "foo/bar/baz",
    "r/woodworking/comments/abc/title",
    "u/alice/comments/abc",
    "user@x.com/jack/status/20",
    "mailto:user@x.com/jack/status/20",
    "ftp://x.com/jack/status/20",
    "v1.2/status/20",
    "i.redd.it/abc123.jpg",
    "v.redd.it/abc123",
  ]) {
    assert.equal(editorTargetInText(text), null, text);
  }
});

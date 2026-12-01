import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonicalSourceUrl,
  cleanExportEntry,
  cleanTagList,
  cleanTagName,
  cleanTitle,
  cursorFor,
  isThumbnail,
  parseCursor,
  startOfUtcDay,
  TAG_NAME_MAX,
  TAGS_PER_ENTRY,
  THUMBNAIL_MAX_BYTES,
  thumbnailKey,
  thumbnailPrefix,
  toExport,
} from "../src/server/historyCore.ts";

test("post links are rebuilt from their parts, and anything else is refused", () => {
  assert.deepEqual(canonicalSourceUrl("https://x.com/jack/status/20?s=20"), {
    platform: "x",
    url: "https://x.com/jack/status/20",
  });
  assert.deepEqual(canonicalSourceUrl("https://www.reddit.com/r/pics/comments/abc123/a_title/"), {
    platform: "reddit",
    url: "https://www.reddit.com/r/pics/comments/abc123/",
  });
  assert.deepEqual(canonicalSourceUrl("https://www.reddit.com/r/pics/comments/abc123/a_title/def456/"), {
    platform: "reddit",
    url: "https://www.reddit.com/r/pics/comments/abc123/_/def456/",
  });
  assert.equal(canonicalSourceUrl("http://x.com/jack/status/20"), null);
  assert.equal(canonicalSourceUrl("https://evil.example/jack/status/20"), null);
  assert.equal(canonicalSourceUrl("https://x.com/jack"), null);
  assert.equal(canonicalSourceUrl("javascript:alert(1)"), null);
  assert.equal(canonicalSourceUrl(42), null);
});

test("titles are collapsed to one line and cut at 140 characters", () => {
  assert.equal(cleanTitle("  Hello\n\n world "), "Hello world");
  assert.equal(cleanTitle("   "), null);
  const long = cleanTitle("a".repeat(300));
  assert.equal(long?.length, 140);
  assert.ok(long?.endsWith("…"));
  const emoji = cleanTitle("a" + "😀".repeat(200));
  assert.equal(Array.from(emoji ?? "").length, 140);
  assert.ok(emoji?.endsWith("😀…"));
});

test("an export keeps only known settings and needs a known kind", () => {
  const entry = cleanExportEntry({
    sourceUrl: "https://x.com/jack/status/20",
    title: "just setting up my twttr",
    kind: "gif",
    settings: { theme: "dark", secret: "nope" },
  });
  assert.deepEqual(entry, {
    platform: "x",
    sourceUrl: "https://x.com/jack/status/20",
    title: "just setting up my twttr",
    kind: "gif",
    settings: '{"theme":"dark"}',
  });
  assert.equal(
    cleanExportEntry({ sourceUrl: "https://x.com/jack/status/20", title: "t", kind: "webp" }),
    null
  );
  assert.equal(
    cleanExportEntry({ sourceUrl: "https://x.com/jack/status/20", title: "t", kind: "png" })?.settings,
    null
  );
});

test("cursors round-trip and junk is ignored", () => {
  const cursor = cursorFor({ created_at: 1764547200000, id: "AbC-_9" });
  assert.deepEqual(parseCursor(cursor), { createdAt: 1764547200000, id: "AbC-_9" });
  assert.equal(parseCursor("nope"), null);
  assert.equal(parseCursor(null), null);
});

test("the daily cap starts over at midnight UTC", () => {
  assert.equal(startOfUtcDay(Date.UTC(2026, 11, 1, 0, 34)), Date.UTC(2026, 11, 1));
});

test("thumbnails must be JPEGs under the cap", () => {
  const jpeg = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set([0xff, 0xd8, 0xff]);
    return bytes;
  };
  assert.equal(isThumbnail(jpeg(1000)), true);
  assert.equal(isThumbnail(jpeg(THUMBNAIL_MAX_BYTES)), true);
  assert.equal(isThumbnail(jpeg(THUMBNAIL_MAX_BYTES + 1)), false);
  assert.equal(isThumbnail(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0])), false);
  assert.equal(isThumbnail(new Uint8Array(0)), false);
});

test("thumbnail keys sit under the account's own prefix", () => {
  assert.equal(thumbnailKey("u1", "e1"), "thumbnails/u1/e1.jpg");
  assert.ok(thumbnailKey("u1", "e1").startsWith(thumbnailPrefix("u1")));
});

test("tag names are trimmed and checked, and an entry's list drops repeats", () => {
  assert.equal(cleanTagName("  #Big   memes "), "Big memes");
  assert.equal(cleanTagName(""), null);
  assert.equal(cleanTagName("x".repeat(TAG_NAME_MAX + 1)), null);
  assert.deepEqual(cleanTagList(["Work", "work", " later "]), ["Work", "later"]);
  assert.equal(cleanTagList(Array.from({ length: TAGS_PER_ENTRY + 1 }, (_, i) => `t${i}`)), null);
  assert.equal(cleanTagList("work"), null);
  assert.deepEqual(cleanTagList([]), []);
});

test("entries carry their pin time and tags", () => {
  const row = {
    id: "a",
    created_at: 1,
    platform: "x",
    source_url: "https://x.com/jack/status/20",
    title: "t",
    kind: "png",
    settings: null,
    has_thumbnail: 0,
  };
  assert.deepEqual(
    [toExport({ ...row, pinned_at: 5, tags: '["memes"]' }).tags, toExport({ ...row, pinned_at: 5, tags: null }).pinnedAt],
    [["memes"], 5]
  );
  assert.deepEqual(toExport({ ...row, pinned_at: null, tags: "[]" }).tags, []);
});

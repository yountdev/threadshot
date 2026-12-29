import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED_IMAGE_HOST,
  allowedImageType,
  httpsTarget,
  MAX_IMAGE_BYTES,
  parseImageTarget,
  parseMediaTarget,
  readLimitedBody,
  REDDIT_VIDEO_PROXY_HOST,
} from "../src/server/img.ts";

test("host matrix: Reddit and pbs.twimg https hosts are allowed", () => {
  const allowed = [
    "https://i.redd.it/abc.jpg",
    "https://preview.redd.it/abc.jpg",
    "https://external-preview.redd.it/abc.jpg",
    "https://www.redditstatic.com/desktop2x/img/favicon/android-icon-192x192.png",
    "https://i.redditmedia.com/abc.jpg",
    "https://pbs.twimg.com/media/abc.jpg",
    "https://pbs.twimg.com/profile_images/1/a_400x400.jpg",
  ];
  for (const href of allowed) {
    const target = parseImageTarget(href);
    assert.ok(target, href);
    assert.equal(target.href, new URL(href).href);
  }
});

test("host matrix: lookalikes, other twimg hosts, http, and IPs are rejected", () => {
  const blocked = [
    "https://evilredd.it/abc.jpg",
    "https://notredd.it.evil.com/abc.jpg",
    "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4",
    "https://abs.twimg.com/emoji/v2/72x72/1f600.png",
    "http://i.redd.it/abc.jpg",
    "https://127.0.0.1/abc.jpg",
    "https://8.8.8.8/abc.jpg",
    "https://example.com/abc.jpg",
    "https://redd.it.attacker.com/abc.jpg",
    "ftp://i.redd.it/abc.jpg",
    "not-a-url",
    "",
  ];
  for (const href of blocked) {
    assert.equal(parseImageTarget(href), null, href);
  }
});

test("ALLOWED_IMAGE_HOST rejects suffix lookalikes and allows Bluesky media hosts", () => {
  assert.equal(ALLOWED_IMAGE_HOST.test("evilredd.it"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("i.redd.it"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("pbs.twimg.com"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("cdn.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.cdn.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.twimg.com"), false);
});

test("REDDIT_VIDEO_PROXY_HOST matches only Reddit media hosts", () => {
  assert.equal(REDDIT_VIDEO_PROXY_HOST.test("i.redd.it"), true);
  assert.equal(REDDIT_VIDEO_PROXY_HOST.test("preview.redd.it"), true);
  assert.equal(REDDIT_VIDEO_PROXY_HOST.test("external-preview.redd.it"), true);
  assert.equal(REDDIT_VIDEO_PROXY_HOST.test("pbs.twimg.com"), false);
  assert.equal(REDDIT_VIDEO_PROXY_HOST.test("cdn.bsky.app"), false);
});

test("allows only jpeg, png, gif, webp, avif, and mp4 only when allowed", () => {
  for (const type of [
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/jpeg; charset=binary",
    "IMAGE/PNG",
    " image/webp ",
  ]) {
    assert.ok(allowedImageType(type), type);
  }
  assert.equal(allowedImageType("video/mp4"), null);
  assert.equal(allowedImageType("video/mp4", { allowVideo: true }), "video/mp4");
});

test("rejects SVG and other Content-Types", () => {
  for (const type of [
    "image/svg+xml",
    "image/svg+xml; charset=utf-8",
    "image/svg",
    "image/x-icon",
    "image/bmp",
    "image/tiff",
    "text/html",
    "video/webm",
    "application/octet-stream",
    "application/json",
    "",
    "jpeg",
  ]) {
    assert.equal(allowedImageType(type), null, type);
  }
});

test("readLimitedBody rejects oversized Content-Length before reading", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.close();
    },
  });
  const upstream = new Response(body, {
    headers: { "Content-Length": String(MAX_IMAGE_BYTES + 1) },
  });
  assert.equal(await readLimitedBody(upstream), null);
});

test("readLimitedBody rejects streams that exceed the cap", async () => {
  const chunk = new Uint8Array(1024).fill(7);
  const body = new ReadableStream({
    start(controller) {
      for (let i = 0; i < Math.ceil(MAX_IMAGE_BYTES / chunk.byteLength) + 2; i += 1) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  assert.equal(await readLimitedBody(new Response(body), MAX_IMAGE_BYTES), null);
});

test("readLimitedBody returns bytes within the cap and accepts Request objects", async () => {
  const bytes = new Uint8Array([10, 20, 30, 40]);
  const got = await readLimitedBody(new Response(bytes), MAX_IMAGE_BYTES);
  assert.ok(got);
  assert.deepEqual([...new Uint8Array(got)], [10, 20, 30, 40]);

  const smallReq = new Request("https://threadshot.app/api/stats", {
    method: "POST",
    body: '{"ok":true}',
  });
  const reqBytes = await readLimitedBody(smallReq, 64);
  assert.ok(reqBytes);
  assert.equal(new TextDecoder().decode(reqBytes), '{"ok":true}');

  const largeReq = new Request("https://threadshot.app/api/stats", {
    method: "POST",
    body: "x".repeat(128),
  });
  assert.equal(await readLimitedBody(largeReq, 64), null);
});

test("httpsTarget and parseMediaTarget strip URL fragments across all hosts", () => {
  assert.equal(
    httpsTarget("https://cdn.example.net/media/pic.jpg#frag")?.href,
    "https://cdn.example.net/media/pic.jpg"
  );
  const cases = [
    ["https://pbs.twimg.com/media/abc.jpg?format=jpg&name=large#1", "https://pbs.twimg.com/media/abc.jpg?format=jpg&name=large"],
    ["https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=12#2", "https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=12"],
    ["https://i.redd.it/abc.jpg#frag1", "https://i.redd.it/abc.jpg"],
    ["https://preview.redd.it/abc.jpg?width=640&s=sig123#frag2", "https://preview.redd.it/abc.jpg?width=640&s=sig123"],
    ["https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg#frag3", "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg"],
  ] as const;

  for (const [raw, expected] of cases) {
    assert.equal(parseMediaTarget(raw)?.href, expected, raw);
  }
  assert.equal(
    parseImageTarget("https://i.redd.it/abc.jpg#section")?.href,
    "https://i.redd.it/abc.jpg"
  );
});

test("parseMediaTarget strips query parameters on static-path hosts", () => {
  const cases = [
    ["https://i.redd.it/abc.jpg?cb=1&foo=bar", "https://i.redd.it/abc.jpg"],
    ["https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg?cb=2", "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg"],
    ["https://video.bsky.app/watch/x/thumbnail.jpg?v=1&cb=3", "https://video.bsky.app/watch/x/thumbnail.jpg"],
    ["https://video.cdn.bsky.app/hls/x/thumbnail.jpg?token=junk", "https://video.cdn.bsky.app/hls/x/thumbnail.jpg"],
    ["https://www.redditstatic.com/desktop2x/img/favicon/icon.png?cb=4", "https://www.redditstatic.com/desktop2x/img/favicon/icon.png"],
    ["https://redditstatic.com/icon.png?cb=5", "https://redditstatic.com/icon.png"],
  ] as const;

  for (const [raw, expected] of cases) {
    assert.equal(parseMediaTarget(raw)?.href, expected, raw);
    assert.equal(parseImageTarget(raw)?.href, expected, raw);
  }
});

test("parseMediaTarget preserves signed Reddit preview params in original order and strips junk", () => {
  assert.equal(
    parseMediaTarget("https://preview.redd.it/abc.jpg?width=640&crop=smart&auto=webp&s=deadbeef1234")?.href,
    "https://preview.redd.it/abc.jpg?width=640&crop=smart&auto=webp&s=deadbeef1234"
  );
  // Original order is preserved even when `s` appears first.
  assert.equal(
    parseMediaTarget("https://external-preview.redd.it/abc.jpg?s=sig_1-2&height=360&format=pjpg&v=enabled&frame=1&blur=40")?.href,
    "https://external-preview.redd.it/abc.jpg?s=sig_1-2&height=360&format=pjpg&v=enabled&frame=1&blur=40"
  );
  // Unknown parameters and duplicate keys are dropped without reordering valid ones.
  assert.equal(
    parseMediaTarget("https://preview.redd.it/abc.gif?format=mp4&cb=999&s=abc123&utm_source=x&s=evil#frag")?.href,
    "https://preview.redd.it/abc.gif?format=mp4&s=abc123"
  );
  assert.equal(
    parseMediaTarget("https://i.redditmedia.com/abc.jpg?w=100&width=640&s=abc123")?.href,
    "https://i.redditmedia.com/abc.jpg?width=640&s=abc123"
  );
  // Without a valid signature parameter `s`, all query parameters are stripped.
  assert.equal(
    parseMediaTarget("https://preview.redd.it/abc.jpg?width=640&cb=1")?.href,
    "https://preview.redd.it/abc.jpg"
  );
  assert.equal(
    parseMediaTarget("https://external-preview.redd.it/abc.jpg?width=640&s=")?.href,
    "https://external-preview.redd.it/abc.jpg"
  );
  assert.equal(
    parseMediaTarget("https://preview.redd.it/abc.jpg?width=640&s=bad!sig")?.href,
    "https://preview.redd.it/abc.jpg"
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED_IMAGE_HOST,
  allowedImageType,
  MAX_IMAGE_BYTES,
  parseImageTarget,
  parseMediaTarget,
  readLimitedBody,
  REDDIT_DASH_HOST,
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

test("v.redd.it DASH manifests and audio streams pass validation while unsafe types and hosts stay rejected", () => {
  assert.equal(REDDIT_DASH_HOST.test("v.redd.it"), true);
  assert.equal(REDDIT_DASH_HOST.test("evilv.redd.it"), false);

  assert.ok(parseMediaTarget("https://v.redd.it/abc123/DASHPlaylist.mpd?a=1"));
  assert.ok(parseMediaTarget("https://v.redd.it/abc123/DASH_AUDIO_128.mp4"));
  assert.ok(parseMediaTarget("https://v.redd.it/abc123/audio"));
  assert.equal(parseMediaTarget("https://v.redd.it/"), null);
  assert.equal(parseMediaTarget("http://v.redd.it/abc123/DASHPlaylist.mpd"), null);
  assert.equal(parseMediaTarget("https://evil.v.redd.it.attacker.com/abc/DASHPlaylist.mpd"), null);

  assert.equal(allowedImageType("application/dash+xml", { host: "v.redd.it" }), "application/dash+xml");
  assert.equal(allowedImageType("application/dash+xml; charset=utf-8", { host: "v.redd.it" }), "application/dash+xml");
  assert.equal(allowedImageType("audio/mp4", { host: "v.redd.it" }), "audio/mp4");
  assert.equal(allowedImageType("video/mp4", { host: "v.redd.it" }), "video/mp4");

  for (const blocked of ["image/svg+xml", "text/html", "application/xml", "text/xml", "image/jpeg"]) {
    assert.equal(allowedImageType(blocked, { host: "v.redd.it" }), null, blocked);
  }
  assert.equal(allowedImageType("application/dash+xml", { host: "i.redd.it" }), null);
  assert.equal(allowedImageType("audio/mp4", { host: "i.redd.it" }), null);
  assert.equal(allowedImageType("application/dash+xml"), null);
  assert.equal(allowedImageType("audio/mp4"), null);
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

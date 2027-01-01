import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED_IMAGE_HOST,
  allowedImageType,
  fetchUpstreamWithRedirects,

  httpsTarget,
  MAX_IMAGE_BYTES,
  parseImageTarget,
  parseMediaTarget,
  readLimitedBody,
  REDDIT_DASH_HOST,
  REDDIT_VIDEO_PROXY_HOST,
  signMediaUrl,
  verifySignedMediaParams,
} from "../src/server/img.ts";
import { mediaKey } from "../src/server/mediaCache.ts";

test("host matrix: Reddit, pbs.twimg, and abs.twimg https hosts are allowed", () => {
  const allowed = [
    "https://i.redd.it/abc.jpg",
    "https://preview.redd.it/abc.jpg",
    "https://external-preview.redd.it/abc.jpg",
    "https://www.redditstatic.com/desktop2x/img/favicon/android-icon-192x192.png",
    "https://i.redditmedia.com/abc.jpg",
    "https://pbs.twimg.com/media/abc.jpg",
    "https://pbs.twimg.com/profile_images/1/a_400x400.jpg",
    "https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png",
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
    "https://ton.twimg.com/dm/123.png",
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

test("ALLOWED_IMAGE_HOST rejects suffix lookalikes and allows Bluesky and Tenor and abs.twimg media hosts", () => {
  assert.equal(ALLOWED_IMAGE_HOST.test("evilredd.it"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("i.redd.it"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("pbs.twimg.com"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("abs.twimg.com"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("cdn.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.cdn.bsky.app"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("media.tenor.com"), true);
  assert.equal(ALLOWED_IMAGE_HOST.test("evilmedia.tenor.com"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("sub.media.tenor.com"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("media.tenor.com.evil.com"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("tenor.com"), false);
  assert.equal(ALLOWED_IMAGE_HOST.test("video.twimg.com"), false);

  const tenorGif = "https://media.tenor.com/abc123/cat.gif?ww=480&hh=270";
  assert.equal(parseImageTarget(tenorGif)?.href, "https://media.tenor.com/abc123/cat.gif");
  assert.equal(parseMediaTarget(tenorGif)?.href, "https://media.tenor.com/abc123/cat.gif");
  assert.equal(parseMediaTarget("http://media.tenor.com/abc123/cat.gif"), null);
  assert.equal(parseMediaTarget("https://evilmedia.tenor.com/abc123/cat.gif"), null);
  assert.equal(parseMediaTarget("https://media.tenor.com.evil.com/abc123/cat.gif"), null);
});

test("pbs.twimg.com preserves underscore name parameters up to 16 chars", () => {
  assert.equal(
    parseMediaTarget("https://pbs.twimg.com/media/abc?format=jpg&name=240x240_2")?.href,
    "https://pbs.twimg.com/media/abc?format=jpg&name=240x240_2"
  );
  assert.equal(
    parseMediaTarget("https://pbs.twimg.com/media/abc?format=png&name=1234567890_12345")?.href,
    "https://pbs.twimg.com/media/abc?format=png&name=1234567890_12345"
  );
  // Over 16 chars or non-alphanumeric/underscore is stripped.
  assert.equal(
    parseMediaTarget("https://pbs.twimg.com/media/abc?format=jpg&name=1234567890_123456")?.href,
    "https://pbs.twimg.com/media/abc?format=jpg"
  );
  assert.equal(
    parseMediaTarget("https://pbs.twimg.com/media/abc?format=jpg&name=bad-value")?.href,
    "https://pbs.twimg.com/media/abc?format=jpg"
  );
});

test("HMAC-signed media tokens verify, fail closed on tamper/expiry/missing key, and share canonical cache keys", async () => {
  const key = "test-signing-key-32-bytes-minimum";
  const now = 1_800_000_000;
  const imgUrl = new URL("https://files.mastodon.social/media/cat.png");
  const vidUrl = new URL("https://files.mastodon.social/media/clip.mp4");

  const signedImg = await signMediaUrl(imgUrl, "image", key, { nowSeconds: now, ttlSeconds: 3600 });
  const signedVid = await signMediaUrl(vidUrl, "video", key, { nowSeconds: now, ttlSeconds: 3600 });

  const imgParams = new URL(signedImg, "https://threadshot.app").searchParams;
  const vidParams = new URL(signedVid, "https://threadshot.app").searchParams;

  const verifiedImg = await verifySignedMediaParams(imgParams, {
    key,
    ownHost: "threadshot.app",
    nowSeconds: now + 100,
  });
  assert.deepEqual(verifiedImg, { target: imgUrl, kind: "image" });

  const verifiedVid = await verifySignedMediaParams(vidParams, {
    key,
    ownHost: "threadshot.app",
    nowSeconds: now + 100,
  });
  assert.deepEqual(verifiedVid, { target: vidUrl, kind: "video" });

  // Missing key fails closed.
  assert.equal(await verifySignedMediaParams(imgParams, { key: "", nowSeconds: now }), null);
  assert.equal(await verifySignedMediaParams(imgParams, { key: undefined, nowSeconds: now }), null);

  // Wrong key fails closed.
  assert.equal(await verifySignedMediaParams(imgParams, { key: "other-key", nowSeconds: now }), null);

  // Expired token fails closed.
  assert.equal(
    await verifySignedMediaParams(imgParams, { key, nowSeconds: now + 3600 }),
    null
  );

  // Tampered kind, target, expiry, or signature fail closed.
  const tamperedKind = new URLSearchParams(imgParams);
  tamperedKind.set("k", "video");
  assert.equal(await verifySignedMediaParams(tamperedKind, { key, nowSeconds: now }), null);

  const tamperedTarget = new URLSearchParams(imgParams);
  tamperedTarget.set("u", "https://files.mastodon.social/media/other.png");
  assert.equal(await verifySignedMediaParams(tamperedTarget, { key, nowSeconds: now }), null);

  const tamperedExp = new URLSearchParams(imgParams);
  tamperedExp.set("exp", String(now + 7200));
  assert.equal(await verifySignedMediaParams(tamperedExp, { key, nowSeconds: now }), null);

  const tamperedSig = new URLSearchParams(imgParams);
  const sig = tamperedSig.get("sig") ?? "";
  tamperedSig.set("sig", (sig[0] === "a" ? "b" : "a") + sig.slice(1));
  assert.equal(await verifySignedMediaParams(tamperedSig, { key, nowSeconds: now }), null);

  // Private/self-referential hosts fail closed even if signed.
  for (const forbidden of [
    "https://127.0.0.1/a.png",
    "https://localhost/a.png",
    "https://threadshot.app/a.png",
    "https://preview.workers.dev/a.png",
    "https://custom.social/a.png",
  ]) {
    const forged = await signMediaUrl(new URL(forbidden), "image", key, { nowSeconds: now });
    assert.equal(
      await verifySignedMediaParams(new URL(forged, "https://custom.social").searchParams, {
        key,
        ownHost: "custom.social",
        nowSeconds: now,
      }),
      null,
      forbidden
    );
  }

  // Different token expiries for the same URL resolve to the exact same canonical cache key.
  const signedLater = await signMediaUrl(imgUrl, "image", key, { nowSeconds: now + 600 });
  const verifiedLater = await verifySignedMediaParams(
    new URL(signedLater, "https://threadshot.app").searchParams,
    { key, nowSeconds: now + 600 }
  );
  assert.ok(verifiedImg && verifiedLater);
  assert.equal(await mediaKey(verifiedImg.target.href), await mediaKey(verifiedLater.target.href));
});

test("fetchUpstreamWithRedirects follows up to 3 valid public HTTPS hops and blocks unsafe redirects", async () => {
  const seen: { url: string; range: string | null }[] = [];
  const res = await fetchUpstreamWithRedirects(new URL("https://cdn.social.org/start.mp4"), {
    headers: { Range: "bytes=0-99" },
    timeoutMs: 5000,
    ownHost: "threadshot.app",
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const range = new Headers(init?.headers).get("range");
      seen.push({ url, range });
      if (url === "https://cdn.social.org/start.mp4") {
        return new Response(null, { status: 302, headers: { location: "/hop1.mp4" } });
      }
      if (url === "https://cdn.social.org/hop1.mp4") {
        return new Response(null, { status: 307, headers: { location: "https://media.other.org/hop2.mp4" } });
      }
      if (url === "https://media.other.org/hop2.mp4") {
        return new Response(null, { status: 301, headers: { location: "https://media.other.org/final.mp4" } });
      }
      return new Response("ok", { status: 206, headers: { "content-type": "video/mp4" } });
    }) as typeof fetch,
  });
  assert.ok(res);
  assert.equal(res.status, 206);
  assert.deepEqual(
    seen.map((entry) => entry.url),
    [
      "https://cdn.social.org/start.mp4",
      "https://cdn.social.org/hop1.mp4",
      "https://media.other.org/hop2.mp4",
      "https://media.other.org/final.mp4",
    ]
  );
  assert.ok(seen.every((entry) => entry.range === "bytes=0-99"));

  // Exceeding 3 hops fails closed.
  const tooMany = await fetchUpstreamWithRedirects(new URL("https://cdn.social.org/loop"), {
    headers: {},
    timeoutMs: 5000,
    fetchImpl: (async () =>
      new Response(null, { status: 302, headers: { location: "https://cdn.social.org/loop" } })) as typeof fetch,
  });
  assert.equal(tooMany, null);

  // Redirects to non-HTTPS, private IPs, credentials, custom ports, or ownHost fail closed without fetching the target.
  for (const location of [
    "http://cdn.social.org/insecure.png",
    "https://127.0.0.1/secret.png",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/secret.png",
    "https://user:pass@cdn.social.org/a.png",
    "https://cdn.social.org:8443/a.png",
    "https://threadshot.app/api/img",
    "https://my.workers.dev/a.png",
    "https://custom.example.net/a.png",
  ]) {
    let calls = 0;
    const blocked = await fetchUpstreamWithRedirects(new URL("https://cdn.social.org/start.png"), {
      headers: {},
      timeoutMs: 5000,
      ownHost: "custom.example.net",
      fetchImpl: (async () => {
        calls += 1;
        return new Response(null, { status: 302, headers: { location } });
      }) as typeof fetch,
    });
    assert.equal(blocked, null, location);
    assert.equal(calls, 1, `should not follow forbidden redirect to ${location}`);
  }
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


test("readLimitedBody rejects oversized Content-Length before reading and cancels stream", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const upstream = new Response(body, {
    headers: { "Content-Length": String(MAX_IMAGE_BYTES + 1) },
  });
  assert.equal(await readLimitedBody(upstream), null);
  assert.equal(cancelled, true);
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

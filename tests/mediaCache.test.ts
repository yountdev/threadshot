import assert from "node:assert/strict";
import { test } from "node:test";

import { canExportLongVideos } from "../src/server/adminStats.ts";
import {
  allowedImageType,
  maxBytesFor,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  parseMediaTarget,
  readLimitedBody,
} from "../src/server/img.ts";
import {
  contentRange,
  declaredLength,
  limitedStream,
  mediaKey,
  objectResponse,
  parseRange,
  resolveRange,
  storeUpstream,
} from "../src/server/mediaCache.ts";
import { pickVariant } from "../src/server/x.ts";
import { isTooLong, maxSeconds } from "../src/lib/animated.ts";

test("media proxy takes X's video host, for MP4 only, and allows abs.twimg.com images", () => {
  assert.ok(parseMediaTarget("https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4"));
  assert.ok(parseMediaTarget("https://pbs.twimg.com/media/a.jpg"));
  assert.ok(parseMediaTarget("https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png"));
  assert.equal(parseMediaTarget("https://evilvideo.twimg.com/a.mp4"), null);
  assert.equal(parseMediaTarget("http://video.twimg.com/a.mp4"), null);
  assert.equal(allowedImageType("video/mp4", { host: "video.twimg.com" }), "video/mp4");
  assert.equal(allowedImageType("image/png", { host: "video.twimg.com" }), null);
  assert.equal(allowedImageType("text/html", { host: "video.twimg.com" }), null);
  assert.equal(allowedImageType("image/png", { host: "pbs.twimg.com" }), "image/png");
});

test("videos get a bigger size cap than pictures, including signed Mastodon videos", () => {
  assert.equal(maxBytesFor("video/mp4", "video.twimg.com"), MAX_VIDEO_BYTES);
  assert.equal(maxBytesFor("video/mp4", "files.mastodon.social", true), MAX_VIDEO_BYTES);
  assert.equal(maxBytesFor("image/png", "files.mastodon.social", true), MAX_IMAGE_BYTES);
  assert.equal(maxBytesFor("video/mp4", "i.redd.it"), MAX_IMAGE_BYTES);
  assert.equal(maxBytesFor("image/gif", "pbs.twimg.com"), MAX_IMAGE_BYTES);
});

test("media keys are stable and don't reveal the URL", async () => {
  const key = await mediaKey("https://pbs.twimg.com/media/a.jpg");
  assert.match(key, /^media\/[0-9a-f]{64}$/);
  assert.equal(key, await mediaKey("https://pbs.twimg.com/media/a.jpg"));
  assert.notEqual(key, await mediaKey("https://pbs.twimg.com/media/b.jpg"));
});

test("media proxy drops made-up query values on X's hosts", () => {
  assert.equal(
    parseMediaTarget("https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=12&x=1")?.href,
    "https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4?tag=12"
  );
  assert.equal(
    parseMediaTarget("https://video.twimg.com/tweet_video/a.mp4?x=2")?.href,
    "https://video.twimg.com/tweet_video/a.mp4"
  );
  assert.equal(parseMediaTarget("https://video.twimg.com/a.m3u8"), null);
  assert.equal(
    parseMediaTarget("https://pbs.twimg.com/media/a?format=jpg&name=small&cb=9")?.href,
    "https://pbs.twimg.com/media/a?format=jpg&name=small"
  );
  assert.equal(
    parseMediaTarget("https://preview.redd.it/a.gif?format=mp4&s=abc")?.href,
    "https://preview.redd.it/a.gif?format=mp4&s=abc"
  );
});

test("Range headers parse to one range or none, rejecting malformed or overflowing values", () => {
  assert.deepEqual(parseRange("bytes=0-99"), { offset: 0, length: 100 });
  assert.deepEqual(parseRange("BYTES=0-99"), { offset: 0, length: 100 });
  assert.deepEqual(parseRange("bytes=10-"), { offset: 10 });
  assert.deepEqual(parseRange("bytes=-30"), { suffix: 30 });
  assert.equal(parseRange("bytes=-"), null);
  assert.equal(parseRange("bytes=0-10,20-30"), null);
  assert.equal(parseRange("bytes=9-3"), null);
  assert.equal(parseRange("bytes=-0"), null);
  assert.equal(parseRange("items=0-1"), null);
  assert.equal(parseRange("bytes=-999999999999999999999"), null);
  assert.equal(parseRange("bytes=0-999999999999999999999"), null);
  assert.equal(parseRange("bytes=999999999999999999999-"), null);
  assert.equal(parseRange(null), null);
});

test("empty, malformed, and compressed upstream bodies have no usable length", () => {
  assert.equal(declaredLength(new Headers({ "content-length": "42" })), 42);
  assert.equal(declaredLength(new Headers({ "content-length": "0" })), 0);
  assert.equal(declaredLength(new Headers({ "content-length": "" })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "   " })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "-5" })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "12.5" })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "999999999999999999999" })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "42", "content-encoding": "gzip" })), null);
  assert.equal(declaredLength(new Headers({ "content-length": "42", "content-encoding": "identity" })), 42);
  assert.equal(declaredLength(new Headers()), null);
});

test("X video variants stay under the proxy cap", () => {
  const variants = [
    { content_type: "video/mp4", url: "https://v/low.mp4", bitrate: 256_000 },
    { content_type: "video/mp4", url: "https://v/mid.mp4", bitrate: 832_000 },
    { content_type: "video/mp4", url: "https://v/high.mp4", bitrate: 2_176_000 },
    { content_type: "application/x-mpegURL", url: "https://v/a.m3u8" },
  ];
  assert.equal(pickVariant(variants, 30, 200_000_000), "https://v/high.mp4");
  assert.equal(pickVariant(variants, 300, 200_000_000), "https://v/low.mp4");
  assert.equal(pickVariant(variants, 300, 700_000_000), "https://v/high.mp4");
  assert.equal(pickVariant(variants, 600, 700_000_000), "https://v/mid.mp4");
  assert.equal(pickVariant(variants, 0, 700_000_000), "https://v/low.mp4");
  assert.equal(pickVariant(variants, 80 * 60, 700_000_000), undefined);
});

test("ranges resolve to offsets and Content-Range values", () => {
  assert.deepEqual(resolveRange({ offset: 10, length: 20 }, 100), { offset: 10, length: 20 });
  assert.deepEqual(resolveRange({ offset: 0, length: 1000 }, 100), { offset: 0, length: 100 });
  assert.equal(resolveRange({ offset: 100 }, 100), "unsatisfiable");
  assert.equal(resolveRange({ suffix: 5 }, 0), "unsatisfiable");
  assert.deepEqual(resolveRange({ offset: 90 }, 100), { offset: 90, length: 10 });
  assert.deepEqual(resolveRange({ suffix: 30 }, 100), { offset: 70, length: 30 });
  assert.deepEqual(resolveRange({ suffix: 300 }, 100), { offset: 0, length: 100 });
  assert.equal(contentRange({ offset: 0, length: 100 }, 100), "bytes 0-99/100");
});

test("only listed accounts get 5-minute videos", () => {
  assert.equal(canExportLongVideos("matt", { ADMIN_USER_IDS: "matt" }), true);
  assert.equal(canExportLongVideos("other", { ADMIN_USER_IDS: "matt" }), false);
  assert.equal(canExportLongVideos("matt", { LONG_VIDEO_USER_IDS: "solo", ADMIN_USER_IDS: "matt" }), false);
  assert.equal(canExportLongVideos("solo", { LONG_VIDEO_USER_IDS: " solo ", ADMIN_USER_IDS: "matt" }), true);
  assert.equal(canExportLongVideos(null, { ADMIN_USER_IDS: "matt" }), false);
});

test("5-minute limit applies to MP4 only", () => {
  assert.equal(maxSeconds("mp4"), 60);
  assert.equal(maxSeconds("mp4", true), 300);
  assert.equal(maxSeconds("gif", true), 15);
  assert.equal(isTooLong("mp4", 120), true);
  assert.equal(isTooLong("mp4", 120, false, true), false);
  assert.equal(isTooLong("mp4", 301, false, true), true);
  assert.equal(isTooLong("gif", 25, true, true), true);
});

test("resolveRange rejects negative or zero sizes and bounds", () => {
  assert.equal(resolveRange({ offset: 0, length: 10 }, 0), "unsatisfiable");
  assert.equal(resolveRange({ offset: -1, length: 10 }, 100), "unsatisfiable");
  assert.equal(resolveRange({ offset: 0, length: 0 }, 100), "unsatisfiable");
  assert.equal(resolveRange({ suffix: 0 }, 100), "unsatisfiable");
  assert.equal(resolveRange({ suffix: -5 }, 100), "unsatisfiable");
});

test("objectResponse serves full 200, partial 206, and unsatisfiable 416 replies", async () => {
  const makeObj = (bytes: Uint8Array, size = bytes.byteLength) => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    return {
      obj: {
        body,
        size,
        httpEtag: '"etag-1"',
        httpMetadata: { contentType: "video/mp4" },
      } as unknown as R2ObjectBody,
      wasCancelled: () => cancelled,
    };
  };

  const full = objectResponse(makeObj(new Uint8Array(100)).obj, null, "r2");
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Content-Length"), "100");
  assert.equal(full.headers.get("ETag"), '"etag-1"');
  assert.equal(full.headers.get("X-Threadshot-Cache"), "r2");

  const partial = objectResponse(makeObj(new Uint8Array(20), 100).obj, { offset: 10, length: 20 }, "r2");
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("Content-Range"), "bytes 10-29/100");
  assert.equal(partial.headers.get("Content-Length"), "20");

  const unsatHolder = makeObj(new Uint8Array(0), 100);
  const unsat = objectResponse(unsatHolder.obj, { offset: 200 }, "r2");
  assert.equal(unsat.status, 416);
  assert.equal(unsat.headers.get("Content-Range"), "bytes */100");
  await Promise.resolve();
  assert.equal(unsatHolder.wasCancelled(), true);
});

test("limitedStream passes streams within the cap and errors when exceeding maxBytes", async () => {
  const okStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.enqueue(new Uint8Array([4, 5]));
      controller.close();
    },
  });
  const okBytes = new Uint8Array(await new Response(limitedStream(okStream, 5)).arrayBuffer());
  assert.deepEqual([...okBytes], [1, 2, 3, 4, 5]);

  const tooBig = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.enqueue(new Uint8Array([4, 5, 6]));
      controller.close();
    },
  });
  await assert.rejects(new Response(limitedStream(tooBig, 5)).arrayBuffer(), /too large/i);
});

test("storeUpstream fallback caps chunked video reads at MAX_IMAGE_BYTES and skips R2 when larger", async () => {
  const stored = new Map<string, { size: number; contentType?: string }>();
  const fakeStore = {
    put: async (key: string, value: ArrayBuffer | ReadableStream, opts?: R2PutOptions) => {
      const size =
        value instanceof ArrayBuffer
          ? value.byteLength
          : (await new Response(value).arrayBuffer()).byteLength;
      stored.set(key, { size, contentType: (opts?.httpMetadata as R2HTTPMetadata | undefined)?.contentType });
      return {} as R2Object;
    },
  } as unknown as R2Bucket;

  const fallbackCap = Math.min(MAX_VIDEO_BYTES, MAX_IMAGE_BYTES);

  // A chunked video within MAX_IMAGE_BYTES is buffered and stored in R2.
  const oneMb = 1024 * 1024;
  const smallChunk = new Uint8Array(oneMb);
  const smallStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(smallChunk);
      controller.close();
    },
  });
  const smallUpstream = new Response(smallStream, { headers: { "content-type": "video/mp4" } });
  const smallOk = await storeUpstream(
    fakeStore,
    "media/small-video",
    smallUpstream,
    "video/mp4",
    MAX_VIDEO_BYTES,
    () => readLimitedBody(smallUpstream, fallbackCap)
  );
  assert.equal(smallOk, true);
  assert.deepEqual(stored.get("media/small-video"), { size: oneMb, contentType: "video/mp4" });

  // Simulate an 11 MB chunked video (no Content-Length) with maxBytes = MAX_VIDEO_BYTES.
  // Fallback reads cap at MAX_IMAGE_BYTES, so it skips R2 storage instead of buffering 128 MB.
  const chunk = new Uint8Array(oneMb);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 11; i += 1) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  const upstream = new Response(stream, { headers: { "content-type": "video/mp4" } });
  const ok = await storeUpstream(
    fakeStore,
    "media/big-video",
    upstream,
    "video/mp4",
    MAX_VIDEO_BYTES,
    () => readLimitedBody(upstream, fallbackCap)
  );
  assert.equal(ok, false);
  assert.equal(stored.has("media/big-video"), false);

  // Empty fallback body is never stored.
  const emptyUpstream = new Response(new Uint8Array(0), { headers: { "content-type": "video/mp4" } });
  const emptyOk = await storeUpstream(
    fakeStore,
    "media/empty",
    emptyUpstream,
    "video/mp4",
    MAX_VIDEO_BYTES,
    () => readLimitedBody(emptyUpstream, fallbackCap)
  );
  assert.equal(emptyOk, false);
  assert.equal(stored.has("media/empty"), false);
});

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
  baseHeaders,
  bufferResponse,
  CACHE_HEADER,
  contentRange,
  createMediaBudgetGuard,
  declaredLength,
  type FixedLengthStreamFactory,
  isEncoded,
  limitedStream,
  MEDIA_CACHE_CONTROL,
  mediaKey,
  objectResponse,
  parseRange,
  resolveRange,
  storeUpstream,
  storeVideo,
  unsatisfiableResponse,
  storeImageIfAllowed,
  storeVideoIfAllowed,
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

const createFakeFixedLengthStream: FixedLengthStreamFactory = (expectedLength) => {
  let written = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      written += chunk.byteLength;
      if (written > expectedLength) {
        controller.error(new Error("FixedLengthStream overflow"));
        return;
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (written !== expectedLength) {
        controller.error(new Error(`FixedLengthStream expected ${expectedLength} bytes, got ${written}`));
      }
    },
  });
};

const toBytes = async (value: ArrayBuffer | ArrayBufferView | string | ReadableStream): Promise<Uint8Array> => {
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(await new Response(value).arrayBuffer());
};

const createFakeR2Bucket = (options: { putReturnsNull?: boolean; putError?: Error } = {}) => {
  const stored = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string }; httpEtag: string }>();
  const putCalls: Array<{ key: string; byteLength: number; httpMetadata?: { contentType?: string } }> = [];

  const bucket: R2Bucket = {
    async get(key) {
      const entry = stored.get(key);
      if (!entry) {
        return null;
      }
      return {
        key,
        uploaded: new Date(),
        size: entry.bytes.byteLength,
        httpEtag: entry.httpEtag,
        httpMetadata: entry.httpMetadata,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(entry.bytes);
            controller.close();
          },
        }),
      };
    },
    async head(key) {
      const entry = stored.get(key);
      if (!entry) {
        return null;
      }
      return {
        key,
        uploaded: new Date(),
        size: entry.bytes.byteLength,
        httpEtag: entry.httpEtag,
        httpMetadata: entry.httpMetadata,
      };
    },
    async put(key, value, putOptions) {
      const bytes = await toBytes(value);
      putCalls.push({ key, byteLength: bytes.byteLength, httpMetadata: putOptions?.httpMetadata });
      if (options.putError) {
        throw options.putError;
      }
      if (options.putReturnsNull) {
        return null as unknown as R2Object;
      }
      const httpEtag = `"etag-${key}"`;
      stored.set(key, { bytes, httpMetadata: putOptions?.httpMetadata, httpEtag });
      return {
        key,
        uploaded: new Date(),
        size: bytes.byteLength,
        httpEtag,
        httpMetadata: putOptions?.httpMetadata,
      };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        stored.delete(key);
      }
    },
    async list() {
      return { objects: [], truncated: false };
    },
  };

  return { bucket, stored, putCalls };
};

const openStream = (onCancel?: () => void | Promise<void>) =>
  new ReadableStream<Uint8Array>({
    cancel() {
      return onCancel?.();
    },
  });

const streamFromChunks = (chunks: Uint8Array[], onCancel?: () => void) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
    cancel() {
      onCancel?.();
    },
  });

test("parseRange rejects unsafe integers and 309+ digit suffixes", () => {
  assert.equal(parseRange(`bytes=-${"9".repeat(310)}`), null);
  assert.equal(parseRange("bytes=-9007199254740992"), null);
  assert.equal(parseRange("bytes=9007199254740992-"), null);
  assert.equal(parseRange(`bytes=${"9".repeat(310)}-`), null);
  assert.equal(parseRange("bytes=0-9007199254740993"), null);
  // 0..MAX_SAFE_INTEGER has length MAX_SAFE_INTEGER + 1, which is not a safe integer.
  assert.equal(parseRange("bytes=0-9007199254740991"), null);
  assert.deepEqual(parseRange("bytes=1-9007199254740991"), { offset: 1, length: 9007199254740991 });
  assert.deepEqual(parseRange("bytes=-9007199254740991"), { suffix: 9007199254740991 });
});

test("baseHeaders and unsatisfiableResponse build expected HTTP headers", async () => {
  assert.deepEqual(baseHeaders("video/mp4", "r2"), {
    "Content-Type": "video/mp4",
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": MEDIA_CACHE_CONTROL,
    "Accept-Ranges": "bytes",
    [CACHE_HEADER]: "r2",
  });

  const res = unsatisfiableResponse(512);
  assert.equal(res.status, 416);
  assert.equal(res.headers.get("content-range"), "bytes */512");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await res.text(), "");
});

test("isEncoded detects non-identity content encodings", () => {
  assert.equal(isEncoded(new Headers()), false);
  assert.equal(isEncoded(new Headers({ "content-encoding": "identity" })), false);
  assert.equal(isEncoded(new Headers({ "content-encoding": " gzip " })), true);
  assert.equal(isEncoded(new Headers({ "content-encoding": "br" })), true);
});

test("objectResponse serves 200 without range, 206 for resolved ranges, and cancels body on 416", async () => {
  const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // Full response without Range header
  const fullObject: R2ObjectBody = {
    key: "media/a",
    uploaded: new Date(),
    size: payload.byteLength,
    httpEtag: '"abc"',
    httpMetadata: { contentType: "video/mp4" },
    body: streamFromChunks([payload]),
  };
  const fullRes = objectResponse(fullObject, null, "r2");
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get("content-type"), "video/mp4");
  assert.equal(fullRes.headers.get("content-length"), "10");
  assert.equal(fullRes.headers.get("content-range"), null);
  assert.equal(fullRes.headers.get("etag"), '"abc"');
  assert.equal(fullRes.headers.get(CACHE_HEADER), "r2");
  assert.deepEqual(new Uint8Array(await fullRes.arrayBuffer()), payload);

  // Explicit full-file Range: bytes=0- must return 206 with Content-Range
  const fullRangeObject: R2ObjectBody = {
    key: "media/a",
    uploaded: new Date(),
    size: payload.byteLength,
    body: streamFromChunks([payload]),
  };
  const fullRangeRes = objectResponse(fullRangeObject, parseRange("bytes=0-"), "r2");
  assert.equal(fullRangeRes.status, 206);
  assert.equal(fullRangeRes.headers.get("content-type"), "application/octet-stream");
  assert.equal(fullRangeRes.headers.get("content-range"), "bytes 0-9/10");
  assert.equal(fullRangeRes.headers.get("content-length"), "10");
  assert.deepEqual(new Uint8Array(await fullRangeRes.arrayBuffer()), payload);

  // Partial Range: bytes=2-5
  const partialSlice = payload.subarray(2, 6);
  const partialObject: R2ObjectBody = {
    key: "media/a",
    uploaded: new Date(),
    size: payload.byteLength,
    httpMetadata: { contentType: "video/mp4" },
    body: streamFromChunks([partialSlice]),
  };
  const partialRes = objectResponse(partialObject, parseRange("bytes=2-5"), "edge");
  assert.equal(partialRes.status, 206);
  assert.equal(partialRes.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(partialRes.headers.get("content-length"), "4");
  assert.equal(partialRes.headers.get(CACHE_HEADER), "edge");
  assert.deepEqual(new Uint8Array(await partialRes.arrayBuffer()), partialSlice);

  // Unsatisfiable range cancels object.body (swallowing cancel rejections) and returns 416
  let cancelled = false;
  const unsatisfiableObject: R2ObjectBody = {
    key: "media/a",
    uploaded: new Date(),
    size: payload.byteLength,
    httpMetadata: { contentType: "video/mp4" },
    body: openStream(async () => {
      cancelled = true;
      throw new Error("cancel failed");
    }),
  };
  const badRes = objectResponse(unsatisfiableObject, parseRange("bytes=10-"), "r2");
  assert.equal(badRes.status, 416);
  assert.equal(badRes.headers.get("content-range"), "bytes */10");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test("bufferResponse wraps ArrayBuffer with content headers and cache state", async () => {
  const bytes = new Uint8Array([10, 20, 30, 40]).buffer;
  const res = bufferResponse(bytes, "image/png", "miss");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("content-length"), "4");
  assert.equal(res.headers.get(CACHE_HEADER), "miss");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array([10, 20, 30, 40]));
});

test("storeUpstream streams known-length bodies via FixedLengthStream fake and checks store.put result", async () => {
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const { bucket, stored, putCalls } = createFakeR2Bucket();
  const streamLengths: number[] = [];
  const factory: FixedLengthStreamFactory = (length) => {
    streamLengths.push(length);
    return createFakeFixedLengthStream(length);
  };

  const upstream = new Response(streamFromChunks([payload.subarray(0, 2), payload.subarray(2)]), {
    headers: { "content-length": String(payload.byteLength) },
  });
  let fallbackCalled = false;
  const ok = await storeUpstream(
    bucket,
    "media/known",
    upstream,
    "video/mp4",
    1024,
    async () => {
      fallbackCalled = true;
      return null;
    },
    factory
  );
  assert.equal(ok, true);
  assert.equal(fallbackCalled, false);
  assert.deepEqual(streamLengths, [6]);
  assert.equal(putCalls.length, 1);
  assert.deepEqual(stored.get("media/known")?.bytes, payload);
  assert.deepEqual(stored.get("media/known")?.httpMetadata, { contentType: "video/mp4" });

  // Known-length path returns false when store.put returns null
  const nullR2 = createFakeR2Bucket({ putReturnsNull: true });
  const upstream2 = new Response(streamFromChunks([payload]), {
    headers: { "content-length": String(payload.byteLength) },
  });
  const nullResult = await storeUpstream(
    nullR2.bucket,
    "media/known-null",
    upstream2,
    "video/mp4",
    1024,
    async () => null,
    createFakeFixedLengthStream
  );
  assert.equal(nullResult, false);
  assert.equal(nullR2.putCalls.length, 1);

  // Known-length path cancels body and returns false when declared is 0 or > maxBytes
  let zeroCancelled = false;
  const zeroUpstream = new Response(openStream(() => { zeroCancelled = true; }), {
    headers: { "content-length": "0" },
  });
  assert.equal(
    await storeUpstream(bucket, "media/zero", zeroUpstream, "video/mp4", 1024, async () => null, createFakeFixedLengthStream),
    false
  );
  assert.equal(zeroCancelled, true);

  let oversizedCancelled = false;
  const oversizedUpstream = new Response(openStream(() => { oversizedCancelled = true; }), {
    headers: { "content-length": "2048" },
  });
  assert.equal(
    await storeUpstream(bucket, "media/big", oversizedUpstream, "video/mp4", 1024, async () => null, createFakeFixedLengthStream),
    false
  );
  assert.equal(oversizedCancelled, true);

  // Default stream factory uses global FixedLengthStream when no factory is injected
  const prevFixedLengthStream = (globalThis as Record<string, unknown>).FixedLengthStream;
  class FakeGlobalFixedLengthStream {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    constructor(length: number) {
      const inner = createFakeFixedLengthStream(length);
      this.readable = inner.readable;
      this.writable = inner.writable;
    }
  }
  (globalThis as Record<string, unknown>).FixedLengthStream = FakeGlobalFixedLengthStream;
  try {
    const defaultUpstream = new Response(streamFromChunks([payload]), {
      headers: { "content-length": String(payload.byteLength) },
    });
    assert.equal(
      await storeUpstream(bucket, "media/default-fixed", defaultUpstream, "video/mp4", 1024, async () => null),
      true
    );
    assert.deepEqual(stored.get("media/default-fixed")?.bytes, payload);
  } finally {
    if (prevFixedLengthStream === undefined) {
      delete (globalThis as Record<string, unknown>).FixedLengthStream;
    } else {
      (globalThis as Record<string, unknown>).FixedLengthStream = prevFixedLengthStream;
    }
  }
});

test("storeUpstream fallback path stores buffered bytes and returns false when store.put returns null", async () => {
  const payload = new Uint8Array([9, 8, 7, 6]);
  const { bucket, stored, putCalls } = createFakeR2Bucket();

  // Unknown length (no Content-Length) uses fallback
  const upstream = new Response(streamFromChunks([payload]));
  const ok = await storeUpstream(bucket, "media/fallback", upstream, "video/mp4", 1024, () =>
    readLimitedBody(upstream, 1024)
  );
  assert.equal(ok, true);
  assert.equal(putCalls.length, 1);
  assert.deepEqual(stored.get("media/fallback")?.bytes, payload);
  assert.deepEqual(stored.get("media/fallback")?.httpMetadata, { contentType: "video/mp4" });

  // Fallback path returns false when store.put returns null
  const nullR2 = createFakeR2Bucket({ putReturnsNull: true });
  const encodedUpstream = new Response(streamFromChunks([payload]), {
    headers: { "content-length": "4", "content-encoding": "gzip" },
  });
  const nullResult = await storeUpstream(nullR2.bucket, "media/fallback-null", encodedUpstream, "video/mp4", 1024, () =>
    readLimitedBody(encodedUpstream, 1024)
  );
  assert.equal(nullResult, false);
  assert.equal(nullR2.putCalls.length, 1);

  // Fallback returning null or empty buffer does not call store.put
  const emptyUpstream = new Response(streamFromChunks([]));
  assert.equal(
    await storeUpstream(bucket, "media/empty", emptyUpstream, "video/mp4", 1024, async () => new ArrayBuffer(0)),
    false
  );
  assert.equal(
    await storeUpstream(bucket, "media/none", new Response(null), "video/mp4", 1024, async () => null),
    false
  );
  assert.equal(putCalls.length, 1);
});

test("limitedStream passes chunks within maxBytes and errors when cumulative bytes exceed maxBytes", async () => {
  const okStream = limitedStream(streamFromChunks([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]), 5);
  assert.deepEqual(new Uint8Array(await new Response(okStream).arrayBuffer()), new Uint8Array([1, 2, 3, 4, 5]));

  const tooBigStream = limitedStream(streamFromChunks([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]), 5);
  await assert.rejects(new Response(tooBigStream).arrayBuffer(), /Upstream media too large/);
});

test("storeVideo passes maxBytes to readLimitedBody and caches fallback videos larger than MAX_IMAGE_BYTES", async () => {
  const { bucket, stored } = createFakeR2Bucket();
  const target = new URL("https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4");
  const overImageCapSize = MAX_IMAGE_BYTES + 1024;
  const bigVideo = new Uint8Array(overImageCapSize);
  bigVideo[0] = 0x11;
  bigVideo[overImageCapSize - 1] = 0x22;

  const seenLimits: number[] = [];
  const ok = await storeVideo(bucket, "media/large-video", target, MAX_VIDEO_BYTES, {
    fetchUpstream: async () =>
      new Response(streamFromChunks([bigVideo]), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    typeOf: (res, url) => allowedImageType(res.headers.get("content-type") ?? "", { host: url.hostname }),
    readBody: (res, limit) => {
      seenLimits.push(limit);
      return readLimitedBody(res, limit);
    },
    createFixedLengthStream: createFakeFixedLengthStream,
  });

  assert.equal(ok, true);
  assert.deepEqual(seenLimits, [MAX_VIDEO_BYTES]);
  const cached = stored.get("media/large-video");
  assert.ok(cached);
  assert.equal(cached.bytes.byteLength, overImageCapSize);
  assert.equal(cached.bytes[0], 0x11);
  assert.equal(cached.bytes[overImageCapSize - 1], 0x22);
  assert.deepEqual(cached.httpMetadata, { contentType: "video/mp4" });
});

test("storeVideo handles known-length videos, rejects bad upstream responses, and catches storage errors", async () => {
  const { bucket, stored } = createFakeR2Bucket();
  const target = new URL("https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/b.mp4");
  const videoBytes = new Uint8Array([1, 2, 3, 4]);

  // Known-length streaming path
  const streamedOk = await storeVideo(bucket, "media/streamed", target, MAX_VIDEO_BYTES, {
    fetchUpstream: async () =>
      new Response(streamFromChunks([videoBytes]), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": String(videoBytes.byteLength) },
      }),
    typeOf: (res, url) => allowedImageType(res.headers.get("content-type") ?? "", { host: url.hostname }),
    createFixedLengthStream: createFakeFixedLengthStream,
  });
  assert.equal(streamedOk, true);
  assert.deepEqual(stored.get("media/streamed")?.bytes, videoBytes);

  // Non-200 response cancels body (swallowing cancel rejections) and returns false
  let cancelled = false;
  const non200 = await storeVideo(bucket, "media/partial", target, MAX_VIDEO_BYTES, {
    fetchUpstream: async () =>
      new Response(
        openStream(async () => {
          cancelled = true;
          throw new Error("cancel failed");
        }),
        {
          status: 206,
          headers: { "content-type": "video/mp4" },
        }
      ),
    typeOf: (res, url) => allowedImageType(res.headers.get("content-type") ?? "", { host: url.hostname }),
  });
  assert.equal(non200, false);
  assert.equal(cancelled, true);

  // Null upstream or disallowed content-type returns false
  assert.equal(
    await storeVideo(bucket, "media/null", target, MAX_VIDEO_BYTES, {
      fetchUpstream: async () => null,
      typeOf: () => "video/mp4",
    }),
    false
  );

  // Storage error is caught and returns false
  const failingR2 = createFakeR2Bucket({ putError: new Error("R2 down") });
  const failedPut = await storeVideo(failingR2.bucket, "media/err", target, MAX_VIDEO_BYTES, {
    fetchUpstream: async () =>
      new Response(streamFromChunks([videoBytes]), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    typeOf: (res, url) => allowedImageType(res.headers.get("content-type") ?? "", { host: url.hostname }),
  });
  assert.equal(failedPut, false);
});


test("fragment and junk-query variants resolve to one canonical mediaKey across hosts", async () => {
  const pairs: [string, string][] = [
    ["https://pbs.twimg.com/media/a.jpg?format=jpg&name=small", "https://pbs.twimg.com/media/a.jpg?format=jpg&name=small&cb=1#frag"],
    ["https://i.redd.it/abc.jpg", "https://i.redd.it/abc.jpg?cb=1#2"],
    ["https://preview.redd.it/a.gif?format=mp4&s=abc", "https://preview.redd.it/a.gif?format=mp4&junk=1&s=abc#part"],
    ["https://external-preview.redd.it/a.jpg?width=640&s=sig1", "https://external-preview.redd.it/a.jpg?width=640&cb=2&s=sig1#top"],
    ["https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg", "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/cid@jpeg?cb=3#frag"],
  ];

  for (const [base, variant] of pairs) {
    const first = parseMediaTarget(base);
    const second = parseMediaTarget(variant);
    assert.ok(first, base);
    assert.ok(second, variant);
    assert.equal(first.href, second.href);
    assert.equal(await mediaKey(first.href), await mediaKey(second.href));
  }
});

test("media budget guard enforces soft R2 storage cap, tracks bursts, and fails closed on errors", async () => {
  let listCalls = 0;
  let storedSizes = [400, 300];
  let shouldThrow = false;
  const store: Pick<R2Bucket, "list"> = {
    async list() {
      listCalls += 1;
      if (shouldThrow) {
        throw new Error("R2 unavailable");
      }
      return {
        objects: storedSizes.map((size, index) => ({
          key: `media/${index}`,
          uploaded: new Date(0),
          size,
        })),
        truncated: false,
      };
    },
  };

  const guard = createMediaBudgetGuard({ budget: 1000, ttlMs: 60_000 });
  assert.equal(await guard.canStore(store, 200, 1_000), true);
  assert.equal(listCalls, 1);

  // Within TTL, local recordWrite updates the cached estimate immediately without re-listing.
  guard.recordWrite(200);
  assert.equal(await guard.canStore(store, 150, 2_000), false);
  assert.equal(await guard.canStore(store, 100, 2_000), true);
  assert.equal(listCalls, 1);

  // After TTL expires, the guard re-measures from R2.
  storedSizes = [100];
  assert.equal(await guard.canStore(store, 500, 70_000), true);
  assert.equal(listCalls, 2);

  // R2 list error fails closed without throwing.
  guard.reset();
  shouldThrow = true;
  assert.equal(await guard.canStore(store, 100, 80_000), false);
});

test("storeImageIfAllowed skips R2 put when rate limit or budget trips while response and edge cache still work", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const puts: string[] = [];
  let bucketBytes = 0;
  const store: Pick<R2Bucket, "list" | "put"> = {
    async list() {
      return {
        objects: bucketBytes > 0 ? [{ key: "media/existing", uploaded: new Date(0), size: bucketBytes }] : [],
        truncated: false,
      };
    },
    async put(key) {
      puts.push(key);
      return { key, uploaded: new Date(0), size: bytes.byteLength };
    },
  };

  const guard = createMediaBudgetGuard({ budget: 10, ttlMs: 60_000 });

  // Rate limit tripped: store.put is skipped, while upstream response can still be served and edge-cached.
  const rateLimited = await storeImageIfAllowed({
    store,
    key: "media/rate-limited",
    bytes,
    type: "image/png",
    isRateLimited: async () => true,
    budgetGuard: guard,
    now: 1_000,
  });
  assert.equal(rateLimited, false);
  assert.deepEqual(puts, []);
  const response = bufferResponse(bytes, "image/png", "miss");
  assert.equal(response.status, 200);

  // Under limit and budget: writes once and records bytes.
  const stored = await storeImageIfAllowed({
    store,
    key: "media/ok",
    bytes,
    type: "image/png",
    isRateLimited: async () => false,
    budgetGuard: guard,
    now: 1_000,
  });
  assert.equal(stored, true);
  assert.deepEqual(puts, ["media/ok"]);

  // Budget tripped (4 + 4 + 4 > 10): third write is skipped cleanly.
  const second = await storeImageIfAllowed({
    store,
    key: "media/ok-2",
    bytes,
    type: "image/png",
    isRateLimited: async () => false,
    budgetGuard: guard,
    now: 1_000,
  });
  assert.equal(second, true);
  const overBudget = await storeImageIfAllowed({
    store,
    key: "media/over-budget",
    bytes,
    type: "image/png",
    isRateLimited: async () => false,
    budgetGuard: guard,
    now: 1_000,
  });
  assert.equal(overBudget, false);
  assert.deepEqual(puts, ["media/ok", "media/ok-2"]);

  // Existing R2 usage over budget also skips put.
  guard.reset();
  bucketBytes = 10;
  const alreadyFull = await storeImageIfAllowed({
    store,
    key: "media/full",
    bytes,
    type: "image/png",
    isRateLimited: async () => false,
    budgetGuard: guard,
    now: 2_000,
  });
  assert.equal(alreadyFull, false);
  assert.deepEqual(puts, ["media/ok", "media/ok-2"]);
});

const withFixedLengthStream = async (run: () => Promise<void>) => {
  const previous = (globalThis as Record<string, unknown>).FixedLengthStream;
  class TestFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
    constructor(expectedBytes: number) {
      let written = 0;
      super({
        transform(chunk, controller) {
          written += chunk.byteLength;
          if (written > expectedBytes) {
            controller.error(new TypeError("FixedLengthStream overflow"));
            return;
          }
          controller.enqueue(chunk);
        },
        flush(controller) {
          if (written !== expectedBytes) {
            controller.error(new TypeError("FixedLengthStream underflow"));
          }
        },
      });
    }
  }
  (globalThis as Record<string, unknown>).FixedLengthStream = TestFixedLengthStream;
  try {
    await run();
  } finally {
    if (previous === undefined) {
      delete (globalThis as Record<string, unknown>).FixedLengthStream;
    } else {
      (globalThis as Record<string, unknown>).FixedLengthStream = previous;
    }
  }
};

const readPutSize = async (value: Parameters<R2Bucket["put"]>[1]): Promise<number> => {
  if (value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }
  if (value instanceof ReadableStream) {
    const reader = value.getReader();
    let total = 0;
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        break;
      }
      total += chunk.byteLength;
    }
    return total;
  }
  return 0;
};

test("storeVideoIfAllowed checks full 200 size and charges actual bytes written after a small 206 playback range", async () => {
  await withFixedLengthStream(async () => {
    const puts: { key: string; size: number }[] = [];
    const store: Pick<R2Bucket, "list" | "put"> = {
      async list() {
        return { objects: [], truncated: false };
      },
      async put(key, value) {
        const size = await readPutSize(value);
        puts.push({ key, size });
        return { key, uploaded: new Date(0), size };
      },
    };

    const playback206 = new Response(new Uint8Array(1024), {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-length": "1024",
        "content-range": "bytes 0-1023/8192",
      },
    });

    // Budget (4 KiB) fits the 1 KiB 206 range, but NOT the full 8 KiB 200 download:
    // store.put must be skipped and the full response body cancelled.
    let cancelled = false;
    const tightGuard = createMediaBudgetGuard({ budget: 4096, ttlMs: 60_000 });
    const skipped = await storeVideoIfAllowed({
      store,
      key: "media/video-too-big",
      playback: playback206,
      maxBytes: MAX_VIDEO_BYTES,
      isRateLimited: async () => false,
      budgetGuard: tightGuard,
      fetchFull: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(8192));
              controller.close();
            },
            cancel() {
              cancelled = true;
            },
          }),
          {
            status: 200,
            headers: { "content-type": "video/mp4", "content-length": "8192" },
          }
        ),
      typeOf: (response) => allowedImageType(response.headers.get("content-type") ?? "", { host: "video.twimg.com" }),
      fallback: (response) => readLimitedBody(response, MAX_IMAGE_BYTES),
      now: 1_000,
    });
    assert.equal(skipped, false);
    assert.equal(cancelled, true);
    assert.deepEqual(puts, []);
    assert.equal(await tightGuard.canStore(store, 4096, 1_000), true);

    // Budget (10 KiB) fits the full 8 KiB 200 download: must store and charge 8192 bytes, NOT 1024.
    const guard = createMediaBudgetGuard({ budget: 10_240, ttlMs: 60_000 });
    const stored = await storeVideoIfAllowed({
      store,
      key: "media/video-ok",
      playback: playback206,
      maxBytes: MAX_VIDEO_BYTES,
      isRateLimited: async () => false,
      budgetGuard: guard,
      fetchFull: async () =>
        new Response(new Uint8Array(8192), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": "8192" },
        }),
      typeOf: (response) => allowedImageType(response.headers.get("content-type") ?? "", { host: "video.twimg.com" }),
      fallback: (response) => readLimitedBody(response, MAX_IMAGE_BYTES),
      now: 1_000,
    });
    assert.equal(stored, true);
    assert.deepEqual(puts, [{ key: "media/video-ok", size: 8192 }]);
    assert.equal(await guard.canStore(store, 2048, 1_000), true);
    assert.equal(await guard.canStore(store, 2049, 1_000), false);
  });
});

test("storeVideoIfAllowed checks lengthless response size before storing and records actual bytes written", async () => {
  const puts: { key: string; size: number }[] = [];
  const store: Pick<R2Bucket, "list" | "put"> = {
    async list() {
      return { objects: [], truncated: false };
    },
    async put(key, value) {
      const size = await readPutSize(value);
      puts.push({ key, size });
      return { key, uploaded: new Date(0), size };
    },
  };

  const makeLengthless = (size: number) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(size));
          controller.close();
        },
      }),
      {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }
    );

  // Lengthless response exceeding budget (3000 > 2000) is not stored and charges 0.
  const tightGuard = createMediaBudgetGuard({ budget: 2000, ttlMs: 60_000 });
  const overBudget = await storeVideoIfAllowed({
    store,
    key: "media/lengthless-too-big",
    playback: makeLengthless(3000),
    maxBytes: MAX_VIDEO_BYTES,
    isRateLimited: async () => false,
    budgetGuard: tightGuard,
    fetchFull: async () => makeLengthless(3000),
    typeOf: (response) => allowedImageType(response.headers.get("content-type") ?? "", { host: "video.twimg.com" }),
    fallback: (response) => readLimitedBody(response, MAX_IMAGE_BYTES),
    now: 1_000,
  });
  assert.equal(overBudget, false);
  assert.deepEqual(puts, []);
  assert.equal(await tightGuard.canStore(store, 2000, 1_000), true);

  // Lengthless response within budget (3000 <= 5000, even though 5000 < MAX_IMAGE_BYTES)
  // is stored and records all 3000 bytes written.
  const guard = createMediaBudgetGuard({ budget: 5000, ttlMs: 60_000 });
  const stored = await storeVideoIfAllowed({
    store,
    key: "media/lengthless-ok",
    playback: makeLengthless(3000),
    maxBytes: MAX_VIDEO_BYTES,
    isRateLimited: async () => false,
    budgetGuard: guard,
    fetchFull: async () => makeLengthless(3000),
    typeOf: (response) => allowedImageType(response.headers.get("content-type") ?? "", { host: "video.twimg.com" }),
    fallback: (response) => readLimitedBody(response, MAX_IMAGE_BYTES),
    now: 1_000,
  });
  assert.equal(stored, true);
  assert.deepEqual(puts, [{ key: "media/lengthless-ok", size: 3000 }]);
  assert.equal(await guard.canStore(store, 2000, 1_000), true);
  assert.equal(await guard.canStore(store, 2001, 1_000), false);

  // A subsequent 2500-byte lengthless write is rejected because 3000 + 2500 > 5000.
  const second = await storeVideoIfAllowed({
    store,
    key: "media/lengthless-second",
    playback: makeLengthless(2500),
    maxBytes: MAX_VIDEO_BYTES,
    isRateLimited: async () => false,
    budgetGuard: guard,
    fetchFull: async () => makeLengthless(2500),
    typeOf: (response) => allowedImageType(response.headers.get("content-type") ?? "", { host: "video.twimg.com" }),
    fallback: (response) => readLimitedBody(response, MAX_IMAGE_BYTES),
    now: 1_000,
  });
  assert.equal(second, false);
  assert.deepEqual(puts, [{ key: "media/lengthless-ok", size: 3000 }]);
});

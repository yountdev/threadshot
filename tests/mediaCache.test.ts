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
  bufferResponse,
  contentRange,
  createMediaBudgetGuard,
  declaredLength,
  mediaKey,
  parseRange,
  resolveRange,
  storeImageIfAllowed,
  storeVideoIfAllowed,
} from "../src/server/mediaCache.ts";
import { pickVariant } from "../src/server/x.ts";
import { isTooLong, maxSeconds } from "../src/lib/animated.ts";

test("media proxy takes X's video host, for MP4 only", () => {
  assert.ok(parseMediaTarget("https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4"));
  assert.ok(parseMediaTarget("https://pbs.twimg.com/media/a.jpg"));
  assert.equal(parseMediaTarget("https://abs.twimg.com/a.png"), null);
  assert.equal(parseMediaTarget("https://evilvideo.twimg.com/a.mp4"), null);
  assert.equal(parseMediaTarget("http://video.twimg.com/a.mp4"), null);
  assert.equal(allowedImageType("video/mp4", { host: "video.twimg.com" }), "video/mp4");
  assert.equal(allowedImageType("image/png", { host: "video.twimg.com" }), null);
  assert.equal(allowedImageType("text/html", { host: "video.twimg.com" }), null);
  assert.equal(allowedImageType("image/png", { host: "pbs.twimg.com" }), "image/png");
});

test("videos get a bigger size cap than pictures", () => {
  assert.equal(maxBytesFor("video/mp4", "video.twimg.com"), MAX_VIDEO_BYTES);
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

test("Range headers parse to one range or none", () => {
  assert.deepEqual(parseRange("bytes=0-99"), { offset: 0, length: 100 });
  assert.deepEqual(parseRange("bytes=10-"), { offset: 10 });
  assert.deepEqual(parseRange("bytes=-30"), { suffix: 30 });
  assert.equal(parseRange("bytes=0-10,20-30"), null);
  assert.equal(parseRange("bytes=9-3"), null);
  assert.equal(parseRange("bytes=-0"), null);
  assert.equal(parseRange("items=0-1"), null);
  assert.equal(parseRange(null), null);
});

test("empty and compressed upstream bodies have no usable length", () => {
  assert.equal(declaredLength(new Headers({ "content-length": "42" })), 42);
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

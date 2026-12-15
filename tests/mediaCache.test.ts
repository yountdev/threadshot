import assert from "node:assert/strict";
import { test } from "node:test";

import { canExportLongVideos } from "../src/server/adminStats.ts";
import { allowedImageType, maxBytesFor, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, parseMediaTarget } from "../src/server/img.ts";
import {
  contentRange,
  declaredLength,
  mediaKey,
  parseRange,
  resolveRange,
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

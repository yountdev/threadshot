import assert from "node:assert/strict";
import { test } from "node:test";

import {
  animatedKind,
  animatedSize,
  blitRegionIndices,
  canSaveVideoAsGif,
  clampRect,
  frameRate,
  GIF_FRAME_MS,
  isTooLong,
  maskBounds,
  placeVideo,
  rebaseTimestamp,
  VIDEO_GIF_MAX_FRAMES,
  VIDEO_GIF_MAX_SECONDS,
  VIDEO_GIF_PIXEL_BUDGET,
  videoGifFrameMs,
  videoGifMaxWidth,
} from "../src/lib/animated.ts";

test("a GIF exports as a GIF and a video as an MP4", () => {
  assert.equal(animatedKind({ isGif: true }), "gif");
  assert.equal(animatedKind({}), "mp4");
});

test("MP4 sizes are even and within the encoder's limit", () => {
  const size = animatedSize("mp4", { width: 390, height: 3001 });
  assert.equal(size.width % 2, 0);
  assert.equal(size.height % 2, 0);
  assert.ok(size.height <= 4096);
});

test("a network frame exports at its own width", () => {
  assert.equal(animatedSize("mp4", { width: 454, height: 568 }, 1080).width, 1080);
});

test("GIFs stay small", () => {
  assert.ok(animatedSize("gif", { width: 454, height: 568 }, 1080).width <= 600);
});

test("cover fills the box and contain fits inside it", () => {
  const box = { width: 100, height: 100 };
  const video = { width: 200, height: 100 };
  assert.deepEqual(placeVideo(box, video, "cover"), { x: -50, y: 0, width: 200, height: 100 });
  assert.deepEqual(placeVideo(box, video, "contain"), { x: 0, y: 25, width: 100, height: 50 });
});

test("a crop shows the chosen part of the video", () => {
  const crop = { x: 0.5, y: 0, width: 0.5, height: 1, aspect: 1 };
  const place = placeVideo({ width: 100, height: 100 }, { width: 200, height: 100 }, "cover", crop);
  assert.deepEqual(place, { x: -100, y: 0, width: 200, height: 100 });
});

test("items over the limit are refused, not trimmed", () => {
  assert.equal(isTooLong("mp4", 60), false);
  assert.equal(isTooLong("mp4", 61), true);
  assert.equal(isTooLong("gif", 15), false);
  assert.equal(isTooLong("gif", 20), true);
});

test("MP4s keep the source frame rate up to 30", () => {
  assert.equal(frameRate("mp4", [24, 60]), 30);
  assert.equal(frameRate("mp4", [24]), 24);
  assert.equal(frameRate("mp4", [Number.NaN]), 30);
});

test("the mask's bounds cover every painted pixel", () => {
  const alpha = [0, 0, 0, 0, 255, 0, 0, 128, 255];
  assert.deepEqual(maskBounds((i) => alpha[i], 3, 3), { x: 1, y: 1, width: 2, height: 2 });
  assert.equal(maskBounds(() => 0, 3, 3), null);
});

test("only short videos with a known length can be saved as a GIF", () => {
  assert.equal(canSaveVideoAsGif({ duration: 5 }), true);
  assert.equal(canSaveVideoAsGif({ duration: VIDEO_GIF_MAX_SECONDS }), true);
  assert.equal(canSaveVideoAsGif({ duration: VIDEO_GIF_MAX_SECONDS + 1 }), false);
  assert.equal(canSaveVideoAsGif({}), false);
  assert.equal(canSaveVideoAsGif({ isGif: true, duration: 3 }), false);
  assert.equal(isTooLong("gif", 21, true), true);
  assert.equal(isTooLong("gif", 20, true), false);
  assert.equal(isTooLong("gif", 10), false);
});

test("a GIF made from a video narrows to stay within the pixel budget", () => {
  const card = { width: 390, height: 700 };
  const frames = VIDEO_GIF_MAX_FRAMES;
  const maxWidth = videoGifMaxWidth(card, frames);
  const size = animatedSize("gif", card, undefined, undefined, maxWidth);
  assert.ok(size.width <= maxWidth);
  assert.ok(size.width * size.height * frames <= VIDEO_GIF_PIXEL_BUDGET);
  assert.equal(videoGifMaxWidth({ width: 390, height: 5000 }, frames), 320);
  assert.equal(videoGifMaxWidth(card, 1) >= 600, true);
});

test("longer videos make GIFs at a lower frame rate, within the frame budget", () => {
  assert.equal(videoGifFrameMs(3), GIF_FRAME_MS);
  assert.equal(videoGifFrameMs(10.5), 70);
  assert.equal(videoGifFrameMs(12), 80);
  assert.equal(videoGifFrameMs(15), 100);
  assert.equal(videoGifFrameMs(20), 140);
  for (const seconds of [1, 5.5, 10.5, 12.3, 15, 17.7, 20]) {
    const frames = Math.round(seconds * frameRate("gif", [], videoGifFrameMs(seconds)));
    assert.ok(frames <= VIDEO_GIF_MAX_FRAMES, `${seconds}s gives ${frames} frames`);
  }
});

test("native GIFs on tall cards narrow to stay within the pixel budget", () => {
  const tallCard = { width: 390, height: 900 };
  const nativeFrames = Math.round(5 * frameRate("gif", [], GIF_FRAME_MS));
  const maxWidth = videoGifMaxWidth(tallCard, nativeFrames);
  const size = animatedSize("gif", tallCard, undefined, undefined, maxWidth);
  assert.ok(size.width < 600);
  assert.ok(size.width > 320);
  assert.ok(size.width <= maxWidth);
  assert.ok(size.width * size.height * nativeFrames <= VIDEO_GIF_PIXEL_BUDGET);

  // Extremely tall cards stay legible at the 320px minimum width floor.
  const veryTallCard = { width: 390, height: 4000 };
  const maxNativeFrames = Math.round(15 * frameRate("gif", [], GIF_FRAME_MS));
  assert.equal(videoGifMaxWidth(veryTallCard, maxNativeFrames), 320);
  assert.equal(animatedSize("gif", veryTallCard, undefined, undefined, 320).width, 320);
});

test("shared A/V timestamp rebasing aligns samples to the video origin and skips negative samples", () => {
  assert.equal(rebaseTimestamp(1.5, 0.5), 1);
  assert.equal(rebaseTimestamp(0.5, 0.5), 0);
  assert.equal(rebaseTimestamp(0.25, 0.5), null);
  assert.equal(rebaseTimestamp(-0.01, 0), null);
  assert.equal(rebaseTimestamp(Number.NaN, 0), null);
  assert.equal(rebaseTimestamp(1, Number.POSITIVE_INFINITY), null);
});

test("clampRect keeps dirty regions inside the canvas bounds", () => {
  assert.deepEqual(clampRect({ x: 10, y: 20, width: 30, height: 40 }, 100, 100), {
    x: 10,
    y: 20,
    width: 30,
    height: 40,
  });
  assert.deepEqual(clampRect({ x: 95, y: 90, width: 10, height: 15 }, 100, 100), {
    x: 95,
    y: 90,
    width: 5,
    height: 10,
  });
  assert.deepEqual(clampRect({ x: -5, y: -2, width: 10, height: 5 }, 100, 100), {
    x: 0,
    y: 0,
    width: 5,
    height: 3,
  });
});

test("blitRegionIndices copies dirty-rect rows into the full-frame palette buffer", () => {
  // 5x4 frame initialized to static background index 7
  const frame = new Uint8Array(5 * 4).fill(7);
  // 2x2 region placed at (2, 1)
  const region = new Uint8Array([1, 2, 3, 4]);
  blitRegionIndices(frame, 5, region, { x: 2, y: 1, width: 2, height: 2 });
  assert.deepEqual(
    Array.from(frame),
    [
      7, 7, 7, 7, 7,
      7, 7, 1, 2, 7,
      7, 7, 3, 4, 7,
      7, 7, 7, 7, 7,
    ]
  );

  // Touching the right and bottom edges (x=3, y=2, 2x2 in 5x4)
  blitRegionIndices(frame, 5, new Uint8Array([9, 8, 6, 5]), { x: 3, y: 2, width: 2, height: 2 });
  assert.deepEqual(
    Array.from(frame),
    [
      7, 7, 7, 7, 7,
      7, 7, 1, 2, 7,
      7, 7, 3, 9, 8,
      7, 7, 7, 6, 5,
    ]
  );

  // 1x1 region at origin (0, 0)
  blitRegionIndices(frame, 5, new Uint8Array([42]), { x: 0, y: 0, width: 1, height: 1 });
  assert.equal(frame[0], 42);

  // Empty region is a no-op
  const snapshot = Uint8Array.from(frame);
  blitRegionIndices(frame, 5, new Uint8Array(), { x: 1, y: 1, width: 0, height: 2 });
  assert.deepEqual(frame, snapshot);
});

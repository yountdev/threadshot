import assert from "node:assert/strict";
import { test } from "node:test";

import {
  animatedKind,
  animatedSize,
  frameRate,
  isTooLong,
  maskBounds,
  placeVideo,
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

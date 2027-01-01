import type { MediaCrop } from "./editor.svelte";

export type AnimatedKind = "gif" | "mp4";
export type ExportKind = "png" | AnimatedKind;

// GIFs grow quickly with length and size, so they are kept shorter and smaller.
export const MAX_SECONDS: Record<AnimatedKind, number> = { gif: 15, mp4: 60 };
// For the accounts the server lists (src/server/adminStats.ts).
export const LONG_VIDEO_MAX_SECONDS = 300;

export const maxSeconds = (kind: AnimatedKind, longVideos = false) =>
  kind === "mp4" && longVideos ? LONG_VIDEO_MAX_SECONDS : MAX_SECONDS[kind];
// A real video turned into a GIF changes every pixel on every frame, so only
// short ones are offered. Longer ones play at a lower frame rate to stay
// within a frame budget, and every GIF is made narrower to stay within a
// budget of pixels encoded, which keeps them to a few MB.
export const VIDEO_GIF_MAX_SECONDS = 20;
export const VIDEO_GIF_MAX_FRAMES = 150;
export const VIDEO_GIF_PIXEL_BUDGET = 35_000_000;
const VIDEO_GIF_MIN_WIDTH = 320;
const MAX_MP4_FPS = 30;
// GIF delays are whole hundredths of a second, so 70ms plays evenly.
export const GIF_FRAME_MS = 70;
const GIF_MAX_WIDTH = 600;
const MP4_SCALE = 2;
const MP4_MAX_SIDE = 4096;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const animatedKind = (item: { isGif?: boolean }): AnimatedKind =>
  item.isGif ? "gif" : "mp4";

// A video can also be saved as a GIF when it's short enough. Videos without a
// known length aren't offered.
export const canSaveVideoAsGif = (item: { isGif?: boolean; duration?: number }) =>
  !item.isGif &&
  item.duration !== undefined &&
  item.duration > 0 &&
  item.duration <= VIDEO_GIF_MAX_SECONDS + 0.05;

// The width a GIF made from a video is capped at, so every frame together
// stays within the pixel budget.
export const videoGifMaxWidth = (
  card: { width: number; height: number },
  frameCount: number
) => {
  const aspect = card.height / card.width;
  const width = Math.sqrt(VIDEO_GIF_PIXEL_BUDGET / Math.max(1, frameCount) / aspect);
  return Math.max(VIDEO_GIF_MIN_WIDTH, Math.floor(width));
};

// H.264 needs even sides. A network's frame is exported at its own width, as
// long as it fits the encoder.
export const animatedSize = (
  kind: AnimatedKind,
  node: { width: number; height: number },
  targetWidth?: number,
  maxSide = MP4_MAX_SIDE,
  gifMaxWidth = GIF_MAX_WIDTH
) => {
  let scale =
    kind === "gif"
      ? Math.min(1.5, Math.min(GIF_MAX_WIDTH, gifMaxWidth) / node.width)
      : targetWidth
        ? targetWidth / node.width
        : MP4_SCALE;
  if (kind === "mp4") {
    scale = Math.min(scale, maxSide / node.width, maxSide / node.height);
  }
  const even = (value: number) => Math.max(2, Math.floor((value * scale) / 2) * 2);
  return { scale, width: even(node.width), height: even(node.height) };
};

// Where a video frame is drawn inside the box it fills, matching how the
// preview lays out its picture: a crop chosen in the editor, or cover/contain.
export const placeVideo = (
  box: { width: number; height: number },
  video: { width: number; height: number },
  fit: "cover" | "contain",
  crop?: MediaCrop
): Rect => {
  if (crop) {
    const boxAspect = box.width / box.height;
    const partWidth = Math.max(1, crop.aspect / boxAspect);
    const partHeight = Math.max(1, boxAspect / crop.aspect);
    return {
      x: ((1 - partWidth) / 2 - (partWidth * crop.x) / crop.width) * box.width,
      y: ((1 - partHeight) / 2 - (partHeight * crop.y) / crop.height) * box.height,
      width: (partWidth / crop.width) * box.width,
      height: (partHeight / crop.height) * box.height,
    };
  }
  const pick = fit === "cover" ? Math.max : Math.min;
  const scale = pick(box.width / video.width, box.height / video.height);
  const width = video.width * scale;
  const height = video.height * scale;
  return {
    x: (box.width - width) / 2,
    y: (box.height - height) / 2,
    width,
    height,
  };
};

// Longer items aren't exported at all rather than cut short.
export const isTooLong = (
  kind: AnimatedKind,
  duration: number,
  fromVideo = false,
  longVideos = false
) => duration > (fromVideo ? VIDEO_GIF_MAX_SECONDS : maxSeconds(kind, longVideos)) + 0.05;

// The delay between frames of a GIF made from a video: 70ms (about 14 fps) up
// to 10.5 seconds, stepping down to 100ms (10 fps) at 15 and 140ms (about
// 7 fps) at 20. GIF delays are
// whole hundredths of a second.
export const videoGifFrameMs = (duration: number) =>
  Math.max(GIF_FRAME_MS, Math.ceil((duration * 1000) / VIDEO_GIF_MAX_FRAMES / 10) * 10);

export const frameRate = (kind: AnimatedKind, sourceRates: number[], gifFrameMs = GIF_FRAME_MS) => {
  if (kind === "gif") {
    return 1000 / gifFrameMs;
  }
  const rate = Math.max(0, ...sourceRates.filter(Number.isFinite));
  return rate > 0 ? Math.min(MAX_MP4_FPS, rate) : MAX_MP4_FPS;
};

// The smallest box holding every pixel the mask paints, or null if none.
export const maskBounds = (
  alpha: (index: number) => number,
  width: number,
  height: number
): Rect | null => {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha(y * width + x) > 0) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return maxX < 0
    ? null
    : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
};

// Rebases a media sample timestamp onto a shared timeline origin, returning
// null when the sample falls before the origin or is non-finite.
export const rebaseTimestamp = (timestamp: number, origin: number): number | null => {
  const rebased = timestamp - origin;
  return Number.isFinite(rebased) && rebased >= 0 ? rebased : null;
};

// Clamps a rectangle to [0, width] x [0, height].
export const clampRect = (rect: Rect, width: number, height: number): Rect => {
  const x = Math.max(0, Math.min(width, Math.floor(rect.x)));
  const y = Math.max(0, Math.min(height, Math.floor(rect.y)));
  const right = Math.max(x, Math.min(width, Math.ceil(rect.x + rect.width)));
  const bottom = Math.max(y, Math.min(height, Math.ceil(rect.y + rect.height)));
  return { x, y, width: right - x, height: bottom - y };
};

// Copies quantized palette indices for a dirty region into a full-frame index buffer.
export const blitRegionIndices = (
  frame: Uint8Array,
  frameWidth: number,
  region: Uint8Array,
  bounds: Rect
) => {
  const { x, y, width, height } = bounds;
  if (width <= 0 || height <= 0) {
    return;
  }
  for (let row = 0; row < height; row++) {
    const srcStart = row * width;
    const dstStart = (y + row) * frameWidth + x;
    frame.set(region.subarray(srcStart, srcStart + width), dstStart);
  }
};

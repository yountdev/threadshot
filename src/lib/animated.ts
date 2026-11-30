import type { MediaCrop } from "./editor.svelte";

export type AnimatedKind = "gif" | "mp4";

// GIFs grow quickly with length and size, so they are kept shorter and smaller.
export const MAX_SECONDS: Record<AnimatedKind, number> = { gif: 15, mp4: 60 };
export const MAX_MP4_FPS = 30;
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

// H.264 needs even sides. A network's frame is exported at its own width, as
// long as it fits the encoder.
export const animatedSize = (
  kind: AnimatedKind,
  node: { width: number; height: number },
  targetWidth?: number,
  maxSide = MP4_MAX_SIDE
) => {
  let scale =
    kind === "gif"
      ? Math.min(1.5, GIF_MAX_WIDTH / node.width)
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
export const isTooLong = (kind: AnimatedKind, duration: number) =>
  duration > MAX_SECONDS[kind] + 0.05;

export const frameRate = (kind: AnimatedKind, sourceRates: number[]) => {
  if (kind === "gif") {
    return 1000 / GIF_FRAME_MS;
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

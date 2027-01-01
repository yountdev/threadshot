export type CropRect = { x: number; y: number; width: number; height: number };
export type CropAxis = keyof CropRect;

// Fractions of the picture: one press moves 1%, with Alt 10%.
const CROP_STEP = 0.01;
const CROP_BIG_STEP = 0.1;

const DIRECTIONS: Record<string, { dx: number; dy: number }> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

// Snaps away float drift so repeated presses land on clean values.
const tidy = (value: number) => Math.round(value * 10000) / 10000;

export const cropPercent = (fraction: number) => Math.round(fraction * 100);

export function cropPercentBounds(rect: CropRect, minSize: number) {
  const minPercent = Math.ceil(minSize * 100);
  return {
    minSize: minPercent,
    maxX: Math.max(0, 100 - cropPercent(rect.width)),
    maxY: Math.max(0, 100 - cropPercent(rect.height)),
    maxWidth: Math.max(minPercent, 100 - cropPercent(rect.x)),
    maxHeight: Math.max(minPercent, 100 - cropPercent(rect.y)),
  };
}

// Updates one crop axis from an integer percentage while keeping the box
// inside the picture and at least minSize on both axes.
export function setCropPercent(
  rect: CropRect,
  axis: CropAxis,
  percent: number,
  minSize: number
): CropRect {
  const fraction = percent / 100;
  if (axis === "x") {
    return { ...rect, x: tidy(clamp(fraction, 0, Math.max(0, 1 - rect.width))) };
  }
  if (axis === "y") {
    return { ...rect, y: tidy(clamp(fraction, 0, Math.max(0, 1 - rect.height))) };
  }
  if (axis === "width") {
    return { ...rect, width: tidy(clamp(fraction, minSize, Math.max(minSize, 1 - rect.x))) };
  }
  return { ...rect, height: tidy(clamp(fraction, minSize, Math.max(minSize, 1 - rect.y))) };
}

// Arrows move the crop; Shift+arrows move its right or bottom edge.
export function cropKeyRect(
  rect: CropRect,
  key: string,
  modifiers: { shift?: boolean; alt?: boolean },
  minSize: number
): CropRect | null {
  const direction = DIRECTIONS[key];
  if (!direction) {
    return null;
  }
  const step = modifiers.alt ? CROP_BIG_STEP : CROP_STEP;
  if (modifiers.shift) {
    return {
      ...rect,
      width: tidy(clamp(rect.width + direction.dx * step, minSize, 1 - rect.x)),
      height: tidy(clamp(rect.height + direction.dy * step, minSize, 1 - rect.y)),
    };
  }
  return {
    ...rect,
    x: tidy(clamp(rect.x + direction.dx * step, 0, 1 - rect.width)),
    y: tidy(clamp(rect.y + direction.dy * step, 0, 1 - rect.height)),
  };
}

// What a screen reader hears for the crop, in pixels once the size is known.
export function describeCrop(rect: CropRect, natural: { width: number; height: number }) {
  if (natural.width && natural.height) {
    const px = (fraction: number, size: number) => Math.round(fraction * size);
    return `${px(rect.width, natural.width)} by ${px(rect.height, natural.height)} pixels, ${px(rect.x, natural.width)} from the left, ${px(rect.y, natural.height)} from the top`;
  }
  const pct = (fraction: number) => `${Math.round(fraction * 100)}%`;
  return `${pct(rect.width)} wide, ${pct(rect.height)} tall, ${pct(rect.x)} from the left, ${pct(rect.y)} from the top`;
}

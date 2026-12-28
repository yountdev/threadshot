// The server's limits for a link's image. A PNG over the byte limit goes as a JPEG.
const SHARE_MAX_BYTES = 5 * 1024 * 1024;
const SHARE_MAX_WIDTH = 4096;
const SHARE_MAX_HEIGHT = 16384;
// iOS Safari won't draw a canvas larger than this.
export const MAX_CANVAS_PIXELS = 16_777_216;

// Keeps the output canvas within iOS Safari's pixel area limit.
export const canvasSafeScale = (width: number, height: number, scale: number) =>
  width > 0 && height > 0
    ? Math.min(scale, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)) * 0.99)
    : scale;

// A long post in a frame makes a wide frame, which the usual export scale
// would turn into an image past the link limits, so it's drawn smaller.
export const shareScale = (width: number, height: number, scale: number) =>
  Math.min(
    canvasSafeScale(width, height, scale),
    (SHARE_MAX_WIDTH - 1) / width,
    (SHARE_MAX_HEIGHT - 1) / height
  );

export const fitShareImage = async (png: Blob) => {
  if (png.size <= SHARE_MAX_BYTES) {
    return png;
  }
  const bitmap = await createImageBitmap(png);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("This image is too large for a link. Download it instead.");
    }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    for (const quality of [0.9, 0.8, 0.65]) {
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (jpeg && jpeg.size <= SHARE_MAX_BYTES) {
        return jpeg;
      }
    }
  } finally {
    bitmap.close();
  }
  throw new Error("This image is too large for a link. Show fewer replies, or download it instead.");
};

// Touch devices share the image, since a download lands in the Files app.
export const isTouchDevice = () => matchMedia("(pointer: coarse)").matches;

export const canShareFile = (...files: File[]) =>
  navigator.canShare?.({ files }) ?? false;

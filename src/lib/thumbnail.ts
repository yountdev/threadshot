// Small JPEG previews for export history, kept under the server's 48 KB cap.
const WIDTH = 240;
const MAX_HEIGHT = 360;
const MAX_BYTES = 48 * 1024;
const QUALITIES = [0.7, 0.55, 0.4];

// Tall cards keep their top, where the author and the start of the post are.
export const thumbnailFrom = async (source: CanvasImageSource & { width: number; height: number }) => {
  const scale = WIDTH / source.width;
  const height = Math.min(MAX_HEIGHT, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, WIDTH, height);
  context.drawImage(source, 0, 0, WIDTH, source.height * scale);
  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (blob && blob.size <= MAX_BYTES) {
      return blob;
    }
  }
  return null;
};

export const thumbnailFromBlob = async (blob: Blob) => {
  const bitmap = await createImageBitmap(blob);
  try {
    return await thumbnailFrom(bitmap);
  } finally {
    bitmap.close();
  }
};

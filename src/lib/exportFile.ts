// The server's limit for a link's image. A PNG over it goes as a JPEG.
const SHARE_MAX_BYTES = 5 * 1024 * 1024;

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

export const canShareFile = (file: File) =>
  navigator.canShare?.({ files: [file] }) ?? false;

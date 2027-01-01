export const SHARE_UPLOAD_CONCURRENCY = 4;

// Uploads multi-part share images with bounded concurrency for parts 2 through N,
// keeping part 1 strictly last so the server activates the share only once all
// other parts exist in storage. Single-part shares skip the worker pool entirely.
export const uploadShareParts = async <T>(
  images: Blob[],
  uploadPart: (image: Blob, part: number, signal?: AbortSignal) => Promise<T>,
  concurrency = SHARE_UPLOAD_CONCURRENCY
): Promise<T> => {
  if (images.length <= 1) {
    return uploadPart(images[0], 1);
  }

  const controller = new AbortController();
  const workerCount = Math.min(Math.max(1, concurrency), images.length - 1);
  let nextIndex = 1;
  let hasFailed = false;
  let firstError: unknown;

  const worker = async () => {
    while (!hasFailed && nextIndex < images.length) {
      const index = nextIndex++;
      try {
        await uploadPart(images[index], index + 1, controller.signal);
      } catch (error) {
        if (!hasFailed) {
          hasFailed = true;
          firstError = error;
          controller.abort();
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (hasFailed) {
    throw firstError;
  }

  return uploadPart(images[0], 1);
};

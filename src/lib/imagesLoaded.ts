const IMAGE_WAIT_MS = 10_000;

interface PendingImage {
  promise: Promise<unknown>;
  target?: Node | null;
}

const pendingImages = new Set<PendingImage>();

// Tracks an async image swap (such as extracting a lit video frame for a black
// or missing thumbnail) so imagesLoaded waits for it without an idle sleep.
export const trackPendingImage = <T>(promise: Promise<T>, target?: Node | null): Promise<T> => {
  const entry: PendingImage = { promise, target };
  pendingImages.add(entry);
  const cleanup = () => {
    pendingImages.delete(entry);
  };
  promise.then(cleanup, cleanup);
  return promise;
};

const pictures = (node: HTMLElement) => [...node.querySelectorAll("img")];

const loaded = (images: HTMLImageElement[]) =>
  Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          const done = () => resolve();
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", done, { once: true });
        })
    )
  );

const pendingFor = (node: HTMLElement) =>
  [...pendingImages]
    .filter((entry) => !entry.target || node.contains(entry.target))
    .map((entry) => entry.promise);

const raceTimeout = async (work: Promise<unknown>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

// Waits for incomplete images and any tracked async video frame swaps inside
// `node`, bounded by `timeoutMs` so a slow or failed load never hangs export.
export const imagesLoaded = async (node: HTMLElement, timeoutMs = IMAGE_WAIT_MS) => {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return;
    }
    const incomplete = pictures(node).filter((img) => !img.complete);
    const pending = pendingFor(node);
    if (!incomplete.length && !pending.length) {
      return;
    }
    await raceTimeout(
      Promise.all([
        incomplete.length ? loaded(incomplete) : undefined,
        pending.length ? Promise.allSettled(pending) : undefined,
      ]),
      remaining
    );
  }
};

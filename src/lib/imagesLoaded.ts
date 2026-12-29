const IMAGE_WAIT_MS = 10_000;
const SETTLE_MS = 400;
const PENDING_VIDEO_SELECTOR = "[data-video-frame-pending]";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pictures = (node: HTMLElement) => [...node.querySelectorAll("img")];
const hasPendingVideoFrames = (node: HTMLElement) =>
  node.querySelector(PENDING_VIDEO_SELECTOR) !== null;
const loaded = (images: HTMLImageElement[]) =>
  Promise.all(
    images
      .filter((img) => !img.complete)
      .map(
        (img) =>
          new Promise((resolve) => {
            img.addEventListener("load", resolve, { once: true });
            img.addEventListener("error", resolve, { once: true });
          })
      )
  );

const waitForPendingFrames = (node: HTMLElement, maxMs: number) => {
  if (!hasPendingVideoFrames(node) || maxMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      observer?.disconnect();
      resolve();
    };
    const timer: ReturnType<typeof setTimeout> | number = setTimeout(finish, maxMs);
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            if (!hasPendingVideoFrames(node)) {
              finish();
            }
          });
    observer?.observe(node, {
      attributes: true,
      attributeFilter: ["data-video-frame-pending"],
      childList: true,
      subtree: true,
    });
  });
};

// Some pictures arrive late, such as a video's first frame swapped in for a
// black or missing thumbnail, so this waits until pending video frames finish
// and no images have changed for a moment. It gives up after a while rather
// than hold up an export for good.
export const imagesLoaded = async (
  node: HTMLElement,
  { waitMs = IMAGE_WAIT_MS, settleMs = SETTLE_MS } = {}
) => {
  const deadline = performance.now() + waitMs;
  const sources = () => pictures(node).map((img) => img.currentSrc || img.src).join("\n");
  while (performance.now() < deadline) {
    const remaining = Math.max(0, deadline - performance.now());
    await Promise.race([
      Promise.all([loaded(pictures(node)), waitForPendingFrames(node, remaining)]),
      wait(remaining),
    ]);
    const before = sources();
    await wait(Math.min(settleMs, Math.max(0, deadline - performance.now())));
    if (
      !hasPendingVideoFrames(node) &&
      sources() === before &&
      pictures(node).every((img) => img.complete)
    ) {
      return;
    }
  }
};

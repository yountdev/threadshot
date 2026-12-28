const IMAGE_WAIT_MS = 10_000;
const SETTLE_MS = 400;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pictures = (node: HTMLElement) => [...node.querySelectorAll("img")];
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

// Some pictures arrive late, such as a video's first frame swapped in for a
// black thumbnail, so this waits until none have changed for a moment. It
// gives up after a while rather than hold up an export for good.
export const imagesLoaded = async (node: HTMLElement) => {
  const deadline = performance.now() + IMAGE_WAIT_MS;
  const sources = () => pictures(node).map((img) => img.currentSrc || img.src).join("\n");
  while (performance.now() < deadline) {
    await Promise.race([loaded(pictures(node)), wait(deadline - performance.now())]);
    const before = sources();
    await wait(SETTLE_MS);
    if (sources() === before && pictures(node).every((img) => img.complete)) {
      return;
    }
  }
};

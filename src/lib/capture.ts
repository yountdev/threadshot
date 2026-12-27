import type { Options } from "modern-screenshot";

// The export lays text out slightly differently from the live page. Each
// cloned element would otherwise keep the exact height AND width it had on
// screen, so a title that wraps differently leaves a gap, and a shrink-to-fit
// header that now needs one pixel more wraps onto a second line and pushes the
// bottom out of the image. Let every cloned box size itself from its content
// instead. The card keeps its width, images keep their size, and boxes
// that must stay fixed opt out with data-keep-size, or only their width with
// data-keep-width. The size is passed in because the preview is zoomed out on
// narrow screens, which would otherwise shrink and clip the image.
export const captureOptions = (
  node: HTMLElement,
  scale: number,
  onClone?: (cloned: HTMLElement) => void
): Options => ({
  width: node.offsetWidth,
  height: node.offsetHeight,
  scale,
  backgroundColor: getComputedStyle(node).backgroundColor,
  onCloneEachNode: (cloned) => {
    if (!(cloned instanceof HTMLElement)) {
      return;
    }
    if (!(cloned instanceof HTMLImageElement) && !cloned.hasAttribute("data-keep-size")) {
      cloned.style.height = "auto";
      if (
        cloned.id !== node.id &&
        !cloned.hasAttribute("data-keep-width") &&
        !(cloned instanceof HTMLTableElement)
      ) {
        cloned.style.width = "auto";
      }
    }
    onClone?.(cloned);
  },
});

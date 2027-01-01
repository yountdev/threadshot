import { bodyBlocks, groupParagraphs, MAX_PARTS, partsNeeded } from "./splitPost.ts";

// Shows one part of a long post in the preview at a time, so each can be
// captured as its own image. Every image keeps the header and the
// watermark (data-split-keep); the posts and media above it (data-split-first) stay on
// the first image only, and everything below the text on the last.
const HIDDEN = "data-split-hidden";
// The first paragraph on an image, which loses the gap above it.
const START = "data-split-start";

export interface SplitPlan {
  body: HTMLElement;
  blocks: HTMLElement[];
  groups: number[][];
}

const findBody = (root: ParentNode) => root.querySelector<HTMLElement>("[data-post-body]");

// Room each image needs past its header for the "1/3" marker, the card's
// bottom padding and the post's padding once the posts above it are hidden.
const PART_EXTRA = 56;
// The smallest share of a part left for text, however tall the header.
const MIN_BUDGET = 160;

// Measures the preview and plans the fewest parts that each fit `limit`, the
// tallest a card can be without shrinking. Null when one image fits.
export const planSplit = (root: HTMLElement, limit: number): SplitPlan | null => {
  const body = findBody(root);
  const card = body?.closest<HTMLElement>(".ap");
  const blocks = body ? bodyBlocks(body) : [];
  if (!body || !card || blocks.length < 2 || !card.offsetHeight) {
    return null;
  }
  // The preview can be scaled down on a phone; sizes are in card pixels.
  const cardBox = card.getBoundingClientRect();
  const scale = cardBox.height / card.offsetHeight || 1;
  const box = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { top: (rect.top - cardBox.top) / scale, height: rect.height / scale };
  };
  const tops = blocks.map((block) => box(block).top);
  const last = box(blocks[blocks.length - 1]);
  const end = last.top + last.height;
  // Each paragraph counts its gap to the next one.
  const heights = blocks.map((_, index) => (index + 1 < blocks.length ? tops[index + 1] : end) - tops[index]);
  const sum = (elements: Iterable<Element>) =>
    Array.from(elements).reduce((total, element) => total + box(element).height, 0);
  // Posts and media above the text show on the first image only.
  const first = sum(
    Array.from(card.querySelectorAll("[data-split-first]")).filter(
      (element) => !element.parentElement?.closest("[data-split-first]") && box(element).top < tops[0]
    )
  );
  // Below the text, every image keeps the watermark and the rows around it,
  // up to the outermost that starts below the text; the rest is on the last.
  const keptRows = new Set<Element>();
  for (const element of card.querySelectorAll("[data-split-keep]")) {
    if (box(element).top < end) {
      continue;
    }
    let row = element;
    while (row.parentElement && row.parentElement !== card && box(row.parentElement).top >= end) {
      row = row.parentElement;
    }
    keptRows.add(row);
  }
  const kept = sum(
    Array.from(keptRows).filter((row) => !Array.from(keptRows).some((other) => other !== row && other.contains(row)))
  );
  // Media or replies can make a card tall, but a split only helps when the
  // text alone is taller than one image's text budget.
  const header = Math.max(0, tops[0] - first);
  const budget = Math.max(MIN_BUDGET, limit - header - kept - PART_EXTRA);
  if (end - tops[0] <= budget) {
    return null;
  }
  // Leading and trailing content stay on the first and last images, so both
  // count before deciding how many parts keep every part within budget.
  heights[0] += first;
  heights[heights.length - 1] += Math.max(0, card.offsetHeight - end - kept);
  const parts = Math.min(MAX_PARTS, partsNeeded(heights, budget));
  const groups = groupParagraphs(heights, parts);
  return groups.length > 1 ? { body, blocks, groups } : null;
};

const hide = (element: Element, hidden: Element[]) => {
  element.setAttribute(HIDDEN, "");
  hidden.push(element);
};

// Hides an element unless something in it must stay, then only the rest of it.
const hideUnlessKept = (element: Element, hidden: Element[]) => {
  if (element.matches("[data-split-keep]")) {
    return;
  }
  if (!element.querySelector("[data-split-keep]")) {
    hide(element, hidden);
    return;
  }
  for (const child of element.children) {
    hideUnlessKept(child, hidden);
  }
};

// Returns a function that puts the preview back.
export const showPart = (root: HTMLElement, plan: SplitPlan, index: number) => {
  const hidden: Element[] = [];
  const shown = new Set(plan.groups[index]);
  const start = index > 0 ? plan.blocks[plan.groups[index][0]] : null;
  start?.setAttribute(START, "");
  plan.blocks.forEach((block, blockIndex) => {
    if (!shown.has(blockIndex)) {
      hide(block, hidden);
    }
  });
  if (index > 0) {
    for (const element of root.querySelectorAll("[data-split-first]")) {
      hide(element, hidden);
    }
  }
  if (index < plan.groups.length - 1) {
    const card = plan.body.closest(".ap") ?? root;
    for (let node: Element = plan.body; node !== card && node.parentElement; node = node.parentElement) {
      for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
        hideUnlessKept(next, hidden);
      }
    }
  }
  const removeMarker = addPartMarker(index, plan.groups.length, plan.body);
  return () => {
    removeMarker();
    start?.removeAttribute(START);
    for (const element of hidden) {
      element.removeAttribute(HIDDEN);
    }
  };
};

// The "2/3" under the text on each image. Returns a function that removes it.
const addPartMarker = (index: number, total: number, after: Element) => {
  const marker = (after.ownerDocument ?? document).createElement("p");
  marker.className = "split-marker";
  marker.textContent = `${index + 1}/${total}`;
  after.after(marker);
  return () => marker.remove();
};

const isSplitMarkerNode = (node: Node | null): boolean =>
  Boolean(
    node &&
      "classList" in node &&
      (node as Element).classList?.contains("split-marker")
  ) || Boolean(node?.parentElement?.classList?.contains("split-marker"));

export type SplitMutationRecord = Pick<
  MutationRecord,
  "type" | "target" | "addedNodes" | "removedNodes"
>;

// Ignores mutations that only add, remove, or update `.split-marker` nodes.
export const hasRelevantSplitMutation = (records: readonly SplitMutationRecord[]): boolean =>
  records.some((record) => {
    if (record.type === "characterData") {
      return !isSplitMarkerNode(record.target);
    }
    if (record.type === "childList") {
      const changed = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
      if (!changed.length) {
        return !isSplitMarkerNode(record.target);
      }
      return changed.some((node) => !isSplitMarkerNode(node));
    }
    return !isSplitMarkerNode(record.target);
  });

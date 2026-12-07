import { bodyBlocks, groupParagraphs } from "./splitPost";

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

export const countBodyBlocks = (root: ParentNode) => {
  const body = findBody(root);
  return body ? bodyBlocks(body).length : 0;
};

export const planSplit = (root: HTMLElement, parts: number): SplitPlan | null => {
  const body = findBody(root);
  const blocks = body ? bodyBlocks(body) : [];
  if (!body || blocks.length < 2) {
    return null;
  }
  // Each paragraph counts its gap to the next one.
  const heights = blocks.map((block, index) =>
    index + 1 < blocks.length ? blocks[index + 1].offsetTop - block.offsetTop : block.offsetHeight
  );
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
  const marker = document.createElement("p");
  marker.className = "split-marker";
  marker.textContent = `${index + 1}/${plan.groups.length}`;
  plan.body.after(marker);
  return () => {
    marker.remove();
    start?.removeAttribute(START);
    for (const element of hidden) {
      element.removeAttribute(HIDDEN);
    }
  };
};

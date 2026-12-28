// A long post goes out as a set of images, one part of its text on each, for
// a carousel on X or Instagram. Parts break only between paragraphs, and are
// cut short enough that the text keeps its size.

// Instagram's carousel limit.
export const MAX_PARTS = 20;

// With no frame shape, a part is at most as tall as a phone screen shows an
// image at full width.
const SCREEN_RATIO = 9 / 16;
// A wide frame can't hold much of a phone-width card; parts stay at least this
// tall so the text isn't cut into slivers.
const MIN_PART_HEIGHT = 320;

// The tallest a card can be before its frame, or a phone screen, has to show
// it smaller than its own width.
export const partHeightLimit = (cardWidth: number, padding: number, ratio?: number) =>
  ratio
    ? Math.max(MIN_PART_HEIGHT, Math.floor((cardWidth + padding * 2) / ratio - padding * 2))
    : Math.round(cardWidth / SCREEN_RATIO);

// The fewest runs, in order, that keep each within `budget`. A paragraph
// taller than the budget gets a run of its own.
export const partsNeeded = (heights: number[], budget: number) => {
  let parts = heights.length ? 1 : 0;
  let run = 0;
  for (const height of heights) {
    if (run > 0 && run + height > budget) {
      parts++;
      run = 0;
    }
    run += height;
  }
  return parts;
};

// Groups paragraphs, in order, into at most `parts` runs whose tallest is as
// short as it can be, so the images come out close in height.
export const groupParagraphs = (heights: number[], parts: number): number[][] => {
  const count = Math.min(parts, heights.length);
  if (count <= 1) {
    return heights.length ? [heights.map((_, index) => index)] : [];
  }
  const sums = [0];
  for (const height of heights) {
    sums.push(sums[sums.length - 1] + height);
  }
  const span = (from: number, to: number) => sums[to] - sums[from];
  // best[runs][i]: the tallest run when the first i paragraphs make that many runs.
  const best = Array.from({ length: count + 1 }, () => new Array<number>(heights.length + 1).fill(Infinity));
  const cut = Array.from({ length: count + 1 }, () => new Array<number>(heights.length + 1).fill(0));
  best[0][0] = 0;
  for (let runs = 1; runs <= count; runs++) {
    for (let i = runs; i <= heights.length; i++) {
      for (let j = runs - 1; j < i; j++) {
        const tallest = Math.max(best[runs - 1][j], span(j, i));
        if (tallest < best[runs][i]) {
          best[runs][i] = tallest;
          cut[runs][i] = j;
        }
      }
    }
  }
  const groups: number[][] = [];
  for (let runs = count, end = heights.length; runs > 0; runs--) {
    const start = cut[runs][end];
    groups.unshift(Array.from({ length: end - start }, (_, offset) => start + offset));
    end = start;
  }
  return groups;
};

interface Block {
  tagName: string;
  children: ArrayLike<Block>;
  childNodes?: ArrayLike<{ nodeType: number; textContent: string | null }>;
}

const INLINE_TAGS = new Set([
  "A", "ABBR", "B", "BR", "CODE", "DEL", "EM", "I", "IMG", "INS", "KBD", "MARK",
  "S", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "U",
]);
const TEXT_NODE = 3;

// Paragraphs only: no loose text or inline tags among the children.
const holdsBlocks = (element: Block) =>
  !Array.from(element.childNodes ?? []).some(
    (child) => child.nodeType === TEXT_NODE && child.textContent?.trim()
  ) && !Array.from(element.children).some((child) => INLINE_TAGS.has(child.tagName));

// The paragraphs a body can split between. Reddit wraps its markdown in one
// <div class="md">, so the paragraphs of a lone wrapper count. A body of
// loose text and links is one block.
export const bodyBlocks = <T extends Block>(body: T): T[] => {
  let parent = body;
  for (;;) {
    const only = parent.children.length === 1 ? (parent.children[0] as T) : null;
    if (!only || !holdsBlocks(parent) || only.tagName !== "DIV" || only.children.length < 2 || !holdsBlocks(only)) {
      break;
    }
    parent = only;
  }
  return holdsBlocks(parent) ? (Array.from(parent.children) as T[]) : [body];
};

// Hacker News starts a text with a bare line before its first <p>, which is
// put in a paragraph of its own so it can't repeat on every split image.
export const wrapLeadText = (html: string) => {
  const first = html.search(/<(p|pre|blockquote|ul|ol|h[1-6]|table|hr|div)\b/i);
  const lead = first < 0 ? "" : html.slice(0, first);
  return lead.trim() ? `<p>${lead}</p>${html.slice(first)}` : html;
};

// "post-threadshot.png" becomes "post-threadshot-1.png".
export const partFileName = (name: string, index: number) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? `${name}-${index + 1}` : `${name.slice(0, dot)}-${index + 1}${name.slice(dot)}`;
};

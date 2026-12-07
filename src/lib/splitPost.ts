// A long post can go out as a set of images, one part of its text on each,
// for a carousel on X or Instagram. Parts break only between paragraphs.
export const SPLIT_FROM = 1000;
const THREE_FROM = 2000;

// How many images a post of this many characters splits into.
export const splitPartCount = (length: number) =>
  length >= THREE_FROM ? 3 : length >= SPLIT_FROM ? 2 : 1;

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
}

const BLOCK_TAGS = new Set(
  ["BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "OL", "P", "PRE", "TABLE", "UL"]
);

// Reddit wraps its markdown in one <div class="md">, so the paragraphs are
// the children of a lone wrapper, when they are paragraphs and not links.
export const bodyBlocks = <T extends Block>(body: T): T[] => {
  let blocks = Array.from(body.children) as T[];
  while (blocks.length === 1 && blocks[0].tagName === "DIV") {
    const inner = Array.from(blocks[0].children) as T[];
    if (!inner.length || !inner.every((child) => BLOCK_TAGS.has(child.tagName))) {
      break;
    }
    blocks = inner;
  }
  return blocks;
};

// "post-threadshot.png" becomes "post-threadshot-1.png".
export const partFileName = (name: string, index: number) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? `${name}-${index + 1}` : `${name.slice(0, dot)}-${index + 1}${name.slice(dot)}`;
};

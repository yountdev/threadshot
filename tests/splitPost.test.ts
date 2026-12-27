import assert from "node:assert/strict";
import { test } from "node:test";

import { planSplit } from "../src/lib/splitCapture.ts";
import { groupParagraphs, partFileName, partHeightLimit, partsNeeded } from "../src/lib/splitPost.ts";

test("a part is as tall as its frame holds at the card's own width", () => {
  // 4:5 frame, 32px padding around a 390px card: 454 x 567.5.
  assert.equal(partHeightLimit(390, 32, 4 / 5), 503);
  // A wide frame holds little, so parts keep a floor.
  assert.equal(partHeightLimit(390, 32, 16 / 9), 320);
  // No frame shape: a phone screen's height at full width.
  assert.equal(partHeightLimit(390, 32), 693);
});

test("as few parts as keep each within the budget", () => {
  assert.equal(partsNeeded([], 500), 0);
  assert.equal(partsNeeded([100, 200, 150], 500), 1);
  assert.equal(partsNeeded([300, 300, 300], 500), 3);
  assert.equal(partsNeeded([200, 200, 200, 200, 200], 500), 3);
  // A paragraph taller than the budget is a part of its own.
  assert.equal(partsNeeded([100, 900, 100], 500), 3);
});

test("paragraphs group into runs of close height, in order", () => {
  assert.deepEqual(groupParagraphs([100, 160, 110, 120], 2), [[0, 1], [2, 3]]);
  assert.deepEqual(groupParagraphs([90, 150, 160, 160], 3), [[0, 1], [2], [3]]);
});

test("there are never more parts than paragraphs", () => {
  assert.deepEqual(groupParagraphs([300, 200], 3), [[0], [1]]);
  assert.deepEqual(groupParagraphs([500], 3), [[0]]);
  assert.deepEqual(groupParagraphs([], 2), []);
});

test("part files are numbered from one", () => {
  assert.equal(partFileName("post-threadshot.png", 0), "post-threadshot-1.png");
  assert.equal(partFileName("threadshot", 2), "threadshot-3");
});

const makeMockCard = ({
  headerHeight,
  paragraphHeights,
  tailHeight = 0,
  keptHeight = 0,
  firstHeight = 0,
}: {
  headerHeight: number;
  paragraphHeights: number[];
  tailHeight?: number;
  keptHeight?: number;
  firstHeight?: number;
}) => {
  let cursor = headerHeight + firstHeight;
  const paragraphs = paragraphHeights.map((height) => {
    const top = cursor;
    cursor += height;
    return {
      tagName: "P",
      children: [],
      childNodes: [],
      getBoundingClientRect: () => ({ top, height }),
    };
  });
  const bodyEnd = cursor;
  const totalHeight = bodyEnd + tailHeight + keptHeight;
  const firstEl = firstHeight
    ? {
        parentElement: null,
        getBoundingClientRect: () => ({ top: headerHeight, height: firstHeight }),
      }
    : null;
  const keptEl = keptHeight
    ? {
        parentElement: null,
        contains: () => false,
        getBoundingClientRect: () => ({ top: bodyEnd + tailHeight, height: keptHeight }),
      }
    : null;

  const card = {
    offsetHeight: totalHeight,
    getBoundingClientRect: () => ({ top: 0, height: totalHeight }),
    querySelectorAll: (selector: string) => {
      if (selector === "[data-split-first]") {
        return firstEl ? [firstEl] : [];
      }
      if (selector === "[data-split-keep]") {
        return keptEl ? [keptEl] : [];
      }
      return [];
    },
  };
  const body = {
    tagName: "DIV",
    children: paragraphs,
    childNodes: [],
    closest: (selector: string) => (selector === ".ap" ? card : null),
  };
  const root = {
    querySelector: (selector: string) => (selector === "[data-post-body]" ? body : null),
  };
  return root as unknown as HTMLElement;
};

test("planSplit checks early exit against chrome-adjusted budget", () => {
  // limit = 500, header = 120, kept = 44, PART_EXTRA = 56 => budget = 280.
  // Two 180px paragraphs = 360px text (<= 500 limit, but > 280 budget) must split.
  const root = makeMockCard({
    headerHeight: 120,
    paragraphHeights: [180, 180],
    keptHeight: 44,
  });
  const plan = planSplit(root, 500);
  assert.ok(plan);
  assert.deepEqual(plan.groups, [[0], [1]]);

  // Short text (260px <= 280 budget) still stays a single image.
  const shortRoot = makeMockCard({
    headerHeight: 120,
    paragraphHeights: [130, 130],
    keptHeight: 44,
  });
  assert.equal(planSplit(shortRoot, 500), null);
});

test("planSplit includes trailing height before partsNeeded so text parts stay within budget", () => {
  // limit = 456, header = 100, kept = 0, PART_EXTRA = 56 => budget = 300.
  // Six 100px paragraphs + 400px trailing media => heights = [100,100,100,100,100,500]
  // partsNeeded = 3 (not 2), keeping text-only parts <= 300px instead of [500, 500].
  const root = makeMockCard({
    headerHeight: 100,
    paragraphHeights: [100, 100, 100, 100, 100, 100],
    tailHeight: 400,
  });
  const plan = planSplit(root, 456);
  assert.ok(plan);
  assert.equal(plan.groups.length, 3);
  const heights = [100, 100, 100, 100, 100, 500];
  const groupTotals = plan.groups.map((group) => group.reduce((sum, idx) => sum + heights[idx], 0));
  for (const total of groupTotals.slice(0, -1)) {
    assert.ok(total <= 300, `expected non-tail part <= 300px, got ${total}px`);
  }
});

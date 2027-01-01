import assert from "node:assert/strict";
import { test } from "node:test";

import { planSplit, showPart } from "../src/lib/splitCapture.ts";

class StubElement {
  tagName: string;
  className = "";
  textContent: string | null = "";
  attributes = new Map<string, string>();
  children: StubElement[] = [];
  parentElement: StubElement | null = null;
  offsetHeight = 0;
  private rect = { top: 0, height: 0 };
  ownerDocument: { createElement: (tag: string) => StubElement };

  constructor(
    tagName: string,
    ownerDocument: { createElement: (tag: string) => StubElement },
    options: {
      className?: string;
      attrs?: Record<string, string>;
      top?: number;
      height?: number;
      offsetHeight?: number;
    } = {}
  ) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    if (options.className) {
      this.className = options.className;
    }
    if (options.attrs) {
      for (const [key, value] of Object.entries(options.attrs)) {
        this.attributes.set(key, value);
      }
    }
    if (options.top !== undefined || options.height !== undefined) {
      this.rect = { top: options.top ?? 0, height: options.height ?? 0 };
    }
    if (options.offsetHeight !== undefined) {
      this.offsetHeight = options.offsetHeight;
    }
  }

  append(...nodes: StubElement[]) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
    return this;
  }

  get nextElementSibling(): StubElement | null {
    if (!this.parentElement) {
      return null;
    }
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  hasAttribute(name: string) {
    return this.attributes.has(name);
  }

  matches(selector: string): boolean {
    if (selector.startsWith(".")) {
      return this.className.split(/\s+/).includes(selector.slice(1));
    }
    if (selector.startsWith("[") && selector.endsWith("]")) {
      return this.attributes.has(selector.slice(1, -1));
    }
    return this.tagName === selector.toUpperCase();
  }

  closest(selector: string): StubElement | null {
    if (this.matches(selector)) {
      return this;
    }
    let current = this.parentElement;
    while (current) {
      if (current.matches(selector)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  contains(other: StubElement): boolean {
    let current: StubElement | null = other;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  querySelectorAll(selector: string): StubElement[] {
    const found: StubElement[] = [];
    const visit = (node: StubElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) {
          found.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  after(node: StubElement) {
    if (!this.parentElement) {
      return;
    }
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) {
      node.parentElement = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, node);
    }
  }

  remove() {
    if (!this.parentElement) {
      return;
    }
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) {
      this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }
}

const makeDoc = () => {
  const doc = {
    createElement: (tag: string) => new StubElement(tag, doc),
  };
  return doc;
};

const buildPreview = (paragraphHeights: number[], scale = 1) => {
  const doc = makeDoc();
  const root = new StubElement("div", doc);
  const cardTop = 10;
  let cursor = 0;

  const headerHeight = 40;
  const header = new StubElement("div", doc, {
    top: cardTop + cursor * scale,
    height: headerHeight * scale,
  });
  cursor += headerHeight;

  const firstOnlyHeight = 60;
  const firstOnly = new StubElement("div", doc, {
    attrs: { "data-split-first": "" },
    top: cardTop + cursor * scale,
    height: firstOnlyHeight * scale,
  });
  cursor += firstOnlyHeight;

  const bodyTop = cursor;
  const paragraphs = paragraphHeights.map((height) => {
    const node = new StubElement("p", doc, {
      top: cardTop + cursor * scale,
      height: height * scale,
    });
    cursor += height;
    return node;
  });
  const body = new StubElement("div", doc, {
    attrs: { "data-post-body": "" },
    top: cardTop + bodyTop * scale,
    height: (cursor - bodyTop) * scale,
  }).append(...paragraphs);

  const commentsHeight = 80;
  const comments = new StubElement("div", doc, {
    top: cardTop + cursor * scale,
    height: commentsHeight * scale,
  });
  cursor += commentsHeight;

  const footerMeta = new StubElement("span", doc, {
    top: cardTop + cursor * scale,
    height: 20 * scale,
  });
  const watermark = new StubElement("span", doc, {
    attrs: { "data-split-keep": "" },
    top: cardTop + cursor * scale,
    height: 20 * scale,
  });
  const footer = new StubElement("div", doc, {
    top: cardTop + cursor * scale,
    height: 30 * scale,
  }).append(footerMeta, watermark);
  cursor += 30;

  const card = new StubElement("article", doc, {
    className: "ap",
    top: cardTop,
    height: cursor * scale,
    offsetHeight: cursor,
  }).append(header, firstOnly, body, comments, footer);

  root.append(card);
  return { root, card, header, firstOnly, body, paragraphs, comments, footer, footerMeta, watermark };
};

test("planSplit returns null when the post body fits within the limit or has fewer than 2 paragraphs", () => {
  const short = buildPreview([120, 120]);
  assert.equal(planSplit(short.root as unknown as HTMLElement, 500), null);

  const single = buildPreview([900]);
  assert.equal(planSplit(single.root as unknown as HTMLElement, 400), null);
});

test("planSplit computes multi-part groups in card pixels even when preview is scaled down", () => {
  const { root } = buildPreview([220, 220, 220, 220], 0.5);
  const plan = planSplit(root as unknown as HTMLElement, 500);
  assert.ok(plan);
  assert.equal(plan.blocks.length, 4);
  assert.ok(plan.groups.length >= 2);
  assert.deepEqual(plan.groups.flat(), [0, 1, 2, 3]);
});

test("showPart hides non-shown paragraphs, data-split-first, and non-kept trailing elements, then restores cleanly", () => {
  const { root, firstOnly, body, paragraphs, comments, footer, footerMeta, watermark } = buildPreview([
    260, 260, 260,
  ]);
  const plan = planSplit(root as unknown as HTMLElement, 450);
  assert.ok(plan);
  assert.equal(plan.groups.length, 3);

  // Part 0: keeps data-split-first, hides paragraphs 1 & 2, hides comments & footerMeta, keeps watermark.
  const restoreFirst = showPart(root as unknown as HTMLElement, plan, 0);
  assert.equal(firstOnly.hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[0].hasAttribute("data-split-start"), false);
  assert.equal(paragraphs[0].hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[1].hasAttribute("data-split-hidden"), true);
  assert.equal(paragraphs[2].hasAttribute("data-split-hidden"), true);
  assert.equal(comments.hasAttribute("data-split-hidden"), true);
  assert.equal(footer.hasAttribute("data-split-hidden"), false);
  assert.equal(footerMeta.hasAttribute("data-split-hidden"), true);
  assert.equal(watermark.hasAttribute("data-split-hidden"), false);
  assert.equal(body.nextElementSibling?.className, "split-marker");
  assert.equal(body.nextElementSibling?.textContent, "1/3");

  restoreFirst();
  assert.equal(paragraphs[1].hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[2].hasAttribute("data-split-hidden"), false);
  assert.equal(comments.hasAttribute("data-split-hidden"), false);
  assert.equal(footerMeta.hasAttribute("data-split-hidden"), false);
  assert.equal(body.nextElementSibling, comments);

  // Final part (index 2): sets data-split-start on paragraph 2, hides data-split-first, keeps trailing comments.
  const restoreLast = showPart(root as unknown as HTMLElement, plan, 2);
  assert.equal(firstOnly.hasAttribute("data-split-hidden"), true);
  assert.equal(paragraphs[0].hasAttribute("data-split-hidden"), true);
  assert.equal(paragraphs[1].hasAttribute("data-split-hidden"), true);
  assert.equal(paragraphs[2].hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[2].hasAttribute("data-split-start"), true);
  assert.equal(comments.hasAttribute("data-split-hidden"), false);
  assert.equal(footerMeta.hasAttribute("data-split-hidden"), false);
  assert.equal(body.nextElementSibling?.className, "split-marker");
  assert.equal(body.nextElementSibling?.textContent, "3/3");

  restoreLast();
  assert.equal(firstOnly.hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[0].hasAttribute("data-split-hidden"), false);
  assert.equal(paragraphs[2].hasAttribute("data-split-start"), false);
  assert.equal(body.nextElementSibling, comments);
});

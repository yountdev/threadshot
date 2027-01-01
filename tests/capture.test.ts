import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { captureOptions } from "../src/lib/capture.ts";

class FakeElement {
  id = "";
  offsetWidth = 390;
  offsetHeight = 600;
  style: { width: string; height: string } = { width: "100%", height: "100px" };
  private attrs = new Set<string>();

  constructor(attrs: string[] = []) {
    for (const attr of attrs) {
      this.attrs.add(attr);
    }
  }

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
}

class FakeImageElement extends FakeElement {}
class FakeTableElement extends FakeElement {}

test("captureOptions preserves table width while resetting non-table widths", () => {
  const prev = {
    HTMLElement: globalThis.HTMLElement,
    HTMLImageElement: globalThis.HTMLImageElement,
    HTMLTableElement: globalThis.HTMLTableElement,
    getComputedStyle: globalThis.getComputedStyle,
  };

  Object.assign(globalThis, {
    HTMLElement: FakeElement,
    HTMLImageElement: FakeImageElement,
    HTMLTableElement: FakeTableElement,
    getComputedStyle: () => ({ backgroundColor: "rgb(255, 255, 255)" }),
  });

  try {
    const root = new FakeElement();
    root.id = "card-root";
    const options = captureOptions(root as unknown as HTMLElement, 3);
    assert.equal(options.width, 390);
    assert.equal(options.height, 600);

    const table = new FakeTableElement();
    table.style.width = "100%";
    table.style.height = "120px";
    options.onCloneEachNode?.(table as unknown as Node);
    assert.equal(table.style.height, "auto");
    assert.equal(table.style.width, "100%");

    const div = new FakeElement();
    div.style.width = "358px";
    div.style.height = "80px";
    options.onCloneEachNode?.(div as unknown as Node);
    assert.equal(div.style.height, "auto");
    assert.equal(div.style.width, "auto");

    const img = new FakeImageElement();
    img.style.width = "40px";
    img.style.height = "40px";
    options.onCloneEachNode?.(img as unknown as Node);
    assert.equal(img.style.height, "40px");
    assert.equal(img.style.width, "40px");
  } finally {
    Object.assign(globalThis, prev);
  }
});

test("export markdown CSS wraps code, tables, and text and uses logical prose properties", () => {
  const css = readFileSync(new URL("../src/styles/global.css", import.meta.url), "utf8");
  assert.match(css, /\.ap \.md \* \+ p,/);
  assert.match(css, /\.ap \.md \{\s*overflow-wrap: anywhere;/);
  assert.match(
    css,
    /\.ap \.md pre \{[\s\S]*white-space: pre-wrap;[\s\S]*overflow-wrap: anywhere;[\s\S]*overflow-x: hidden;/,
  );
  assert.match(
    css,
    /\.ap \.md table \{[\s\S]*width: 100%;[\s\S]*table-layout: fixed;[\s\S]*border-collapse: collapse;/,
  );
  assert.match(css, /\.ap \.md ul \{[\s\S]*padding-inline-start: 1\.5rem;/);
  assert.match(css, /\.ap \.md ol \{[\s\S]*padding-inline-start: 1\.5rem;/);
  assert.match(
    css,
    /\.ap \.md blockquote \{[\s\S]*border-inline-start: 4px solid var\(--ap-line\);[\s\S]*padding-inline-start: 0\.75rem;/,
  );
});

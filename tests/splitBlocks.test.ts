import assert from "node:assert/strict";
import { test } from "node:test";

import { bodyBlocks } from "../src/lib/splitPost.ts";

interface Node {
  tagName: string;
  children: Node[];
  name?: string;
}

const node = (tagName: string, children: Node[] = [], name?: string): Node => ({ tagName, children, name });
const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, index) => node("P", [], `p${index}`));

test("X and Hacker News bodies split at their own children", () => {
  const blocks = bodyBlocks(node("DIV", paragraphs(3)));
  assert.deepEqual(blocks.map((block) => block.name), ["p0", "p1", "p2"]);
});

test("Reddit's lone markdown wrapper is looked inside", () => {
  const body = node("DIV", [node("DIV", paragraphs(4))]);
  assert.equal(bodyBlocks(body).length, 4);
});

test("a lone paragraph or empty body stays as it is", () => {
  assert.equal(bodyBlocks(node("DIV", [node("P", [node("A")])])).length, 1);
  assert.equal(bodyBlocks(node("DIV", [node("DIV")])).length, 1);
  assert.equal(bodyBlocks(node("DIV")).length, 0);
});

test("a lone wrapper of links and line breaks is not split inside", () => {
  const body = node("DIV", [node("DIV", [node("A"), node("BR"), node("A")])]);
  assert.equal(bodyBlocks(body).length, 1);
});

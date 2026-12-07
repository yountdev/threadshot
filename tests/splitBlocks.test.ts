import assert from "node:assert/strict";
import { test } from "node:test";

import { bodyBlocks, wrapLeadText } from "../src/lib/splitPost.ts";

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

const text = (content: string) => ({ nodeType: 3, textContent: content });

test("a Reddit wrapper holding other blocks, like a nested div, still splits", () => {
  const body = node("DIV", [node("DIV", [node("P"), node("DIV"), node("FIGURE")])]);
  assert.equal(bodyBlocks(body).length, 3);
});

test("a body of loose text and links is one block", () => {
  const body = { ...node("DIV", [node("A"), node("BR"), node("A")]), childNodes: [text("Hi "), text(" ")] };
  assert.deepEqual(bodyBlocks(body), [body]);
  const spaced = { ...node("DIV", paragraphs(2)), childNodes: [text("\n"), text("\n")] };
  assert.equal(bodyBlocks(spaced).length, 2);
});

test("Hacker News' bare first line gets a paragraph of its own", () => {
  assert.equal(wrapLeadText("Intro<p>Two<p>Three"), "<p>Intro</p><p>Two<p>Three");
  assert.equal(wrapLeadText("<p>One</p>"), "<p>One</p>");
  assert.equal(wrapLeadText("Only a line"), "Only a line");
});

test("loose text before a lone wrapper keeps the body whole", () => {
  const body = { ...node("DIV", [node("DIV", paragraphs(2))]), childNodes: [text("Intro")] };
  assert.deepEqual(bodyBlocks(body), [body]);
  assert.equal(wrapLeadText("Intro<hr><p>Two"), "<p>Intro</p><hr><p>Two");
});

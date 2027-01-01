import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hasRelevantSplitMutation, type SplitMutationRecord } from "../src/lib/splitCapture.ts";

const makeNode = (classes: string[] = [], parentElement: unknown = null) =>
  ({
    classList: {
      contains: (name: string) => classes.includes(name),
    },
    parentElement,
  }) as unknown as Node;

test("hasRelevantSplitMutation ignores split-marker additions and removals", () => {
  const marker = makeNode(["split-marker"]);
  const body = makeNode(["md"]);
  const records: SplitMutationRecord[] = [
    {
      type: "childList",
      target: body,
      addedNodes: [marker] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
    {
      type: "childList",
      target: body,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [marker] as unknown as NodeList,
    },
  ];
  assert.equal(hasRelevantSplitMutation(records), false);
});

test("hasRelevantSplitMutation ignores text changes inside a split-marker", () => {
  const marker = makeNode(["split-marker"]);
  const markerText = makeNode([], marker);
  const records: SplitMutationRecord[] = [
    {
      type: "characterData",
      target: markerText,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ];
  assert.equal(hasRelevantSplitMutation(records), false);
});

test("hasRelevantSplitMutation accepts card content additions and text changes", () => {
  const paragraph = makeNode([]);
  const textNode = makeNode([], paragraph);
  const marker = makeNode(["split-marker"]);
  const body = makeNode(["md"]);

  assert.equal(
    hasRelevantSplitMutation([
      {
        type: "childList",
        target: body,
        addedNodes: [marker, paragraph] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ]),
    true
  );

  assert.equal(
    hasRelevantSplitMutation([
      {
        type: "characterData",
        target: textNode,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ]),
    true
  );
});

test("ExportActions observes PREVIEW_CONTAINER_ID instead of document.body", () => {
  const exportActions = readFileSync(
    new URL("../src/components/editor/ExportActions.svelte", import.meta.url),
    "utf8"
  );
  const editorSvelte = readFileSync(
    new URL("../src/components/Editor.svelte", import.meta.url),
    "utf8"
  );
  assert.ok(exportActions.includes("PREVIEW_CONTAINER_ID"));
  assert.ok(!exportActions.includes("observer.observe(document.body"));
  assert.ok(exportActions.includes("hasRelevantSplitMutation"));
  assert.ok(editorSvelte.includes("id={PREVIEW_CONTAINER_ID}"));
});

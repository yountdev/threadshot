import assert from "node:assert/strict";
import { test } from "node:test";

import { findFocusTarget, focusFirst, restoreFocus, type Focusable } from "../src/lib/focus.ts";

const makeTarget = (
  name: string,
  options: { isConnected?: boolean; disabled?: boolean; hidden?: boolean } = {}
): Focusable & { name: string; focused: number } => ({
  name,
  isConnected: options.isConnected ?? true,
  disabled: options.disabled ?? false,
  hidden: options.hidden ?? false,
  focused: 0,
  focus() {
    this.focused += 1;
  },
});

test("findFocusTarget picks the first connected, enabled, visible candidate", () => {
  const disconnected = makeTarget("disconnected", { isConnected: false });
  const disabled = makeTarget("disabled", { disabled: true });
  const hidden = makeTarget("hidden", { hidden: true });
  const valid = makeTarget("valid");
  const backup = makeTarget("backup");

  const picked = findFocusTarget([null, undefined, disconnected, disabled, hidden, () => valid, backup]);
  assert.equal(picked, valid);
});

test("findFocusTarget returns null when no candidate is usable", () => {
  const disconnected = makeTarget("disconnected", { isConnected: false });
  assert.equal(findFocusTarget([null, () => undefined, disconnected]), null);
});

test("focusFirst focuses the chosen candidate and ignores later ones", () => {
  const first = makeTarget("first", { isConnected: false });
  const second = makeTarget("second");
  const third = makeTarget("third");

  const picked = focusFirst([first, second, third]);
  assert.equal(picked, second);
  assert.equal(first.focused, 0);
  assert.equal(second.focused, 1);
  assert.equal(third.focused, 0);
});

test("restoreFocus waits for DOM update before resolving lazy candidates", async () => {
  let mounted: ReturnType<typeof makeTarget> | null = null;
  const fallback = makeTarget("fallback");

  const target = await restoreFocus(
    [() => mounted, fallback],
    async () => {
      mounted = makeTarget("mounted");
    }
  );

  assert.equal(target, mounted);
  assert.equal(mounted?.focused, 1);
  assert.equal(fallback.focused, 0);
});

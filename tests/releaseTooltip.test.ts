import assert from "node:assert/strict";
import { test } from "node:test";

import {
  initialReleaseTooltipState,
  isReleaseTooltipOpen,
  transitionReleaseTooltip,
} from "../src/lib/releaseTooltip.ts";

test("opens on hover or focus and stays closed initially", () => {
  const initial = initialReleaseTooltipState();
  assert.equal(isReleaseTooltipOpen(initial), false);

  const hovered = transitionReleaseTooltip(initial, "pointerenter");
  assert.equal(isReleaseTooltipOpen(hovered), true);

  const focused = transitionReleaseTooltip(initial, "focus");
  assert.equal(isReleaseTooltipOpen(focused), true);
});

test("Escape dismisses while hovered without losing hover state, and reopens after pointerleave", () => {
  let state = transitionReleaseTooltip(initialReleaseTooltipState(), "pointerenter");
  state = transitionReleaseTooltip(state, "escape");
  assert.equal(state.hovered, true);
  assert.equal(state.dismissed, true);
  assert.equal(isReleaseTooltipOpen(state), false);

  // Moving pointer away resets dismissed so the next hover opens the tooltip again.
  state = transitionReleaseTooltip(state, "pointerleave");
  assert.equal(state.dismissed, false);
  assert.equal(isReleaseTooltipOpen(state), false);

  state = transitionReleaseTooltip(state, "pointerenter");
  assert.equal(isReleaseTooltipOpen(state), true);
});

test("Escape dismisses while focused without moving focus, and reopens after blur", () => {
  let state = transitionReleaseTooltip(initialReleaseTooltipState(), "focus");
  state = transitionReleaseTooltip(state, "escape");
  assert.equal(state.focused, true);
  assert.equal(state.dismissed, true);
  assert.equal(isReleaseTooltipOpen(state), false);

  state = transitionReleaseTooltip(state, "blur");
  assert.equal(state.dismissed, false);
  assert.equal(isReleaseTooltipOpen(state), false);

  state = transitionReleaseTooltip(state, "focus");
  assert.equal(isReleaseTooltipOpen(state), true);
});

test("stays dismissed until both hover and focus have left", () => {
  let state = transitionReleaseTooltip(initialReleaseTooltipState(), "focus");
  state = transitionReleaseTooltip(state, "pointerenter");
  state = transitionReleaseTooltip(state, "escape");
  assert.equal(isReleaseTooltipOpen(state), false);

  // Leaving with the pointer while still focused keeps the tooltip dismissed.
  state = transitionReleaseTooltip(state, "pointerleave");
  assert.equal(state.dismissed, true);
  assert.equal(isReleaseTooltipOpen(state), false);

  // Once focus also leaves, dismissed resets.
  state = transitionReleaseTooltip(state, "blur");
  assert.equal(state.dismissed, false);
});

test("Escape does nothing when the tooltip is closed", () => {
  const initial = initialReleaseTooltipState();
  const afterEscape = transitionReleaseTooltip(initial, "escape");
  assert.deepEqual(afterEscape, initial);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bindReleaseTooltip,
  initialReleaseTooltipState,
  isReleaseTooltipOpen,
  transitionReleaseTooltip,
  type ReleaseTooltipDocument,
  type ReleaseTooltipTrigger,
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

test("initialReleaseTooltipState accepts initial hovered and focused flags", () => {
  const hovered = initialReleaseTooltipState({ hovered: true });
  assert.deepEqual(hovered, { hovered: true, focused: false, dismissed: false });
  assert.equal(isReleaseTooltipOpen(hovered), true);

  const focused = initialReleaseTooltipState({ focused: true });
  assert.deepEqual(focused, { hovered: false, focused: true, dismissed: false });
  assert.equal(isReleaseTooltipOpen(focused), true);
});

const createFakeTooltipEnv = (initial: { hovered?: boolean; focused?: boolean } = {}) => {
  const triggerListeners = new Map<string, Set<EventListener>>();
  const docListeners = new Map<string, Set<(event: { key: string }) => void>>();
  let isHovered = initial.hovered ?? false;

  const trigger: ReleaseTooltipTrigger & {
    dataset: Record<string, string | undefined>;
    emit: (type: string) => void;
    setHovered: (value: boolean) => void;
    listenerCount: (type: string) => number;
  } = {
    dataset: {},
    matches(selector) {
      return selector === ":hover" && isHovered;
    },
    addEventListener(type, listener) {
      const set = triggerListeners.get(type) ?? new Set();
      set.add(listener);
      triggerListeners.set(type, set);
    },
    removeEventListener(type, listener) {
      triggerListeners.get(type)?.delete(listener);
    },
    emit(type) {
      for (const listener of triggerListeners.get(type) ?? []) {
        listener({} as Event);
      }
    },
    setHovered(value) {
      isHovered = value;
    },
    listenerCount(type) {
      return triggerListeners.get(type)?.size ?? 0;
    },
  };

  let activeElement: unknown = initial.focused ? trigger : null;
  const doc: ReleaseTooltipDocument & {
    emitKeydown: (key: string) => void;
    setActiveElement: (value: unknown) => void;
    listenerCount: (type: string) => number;
  } = {
    get activeElement() {
      return activeElement;
    },
    addEventListener(type, listener) {
      const set = docListeners.get(type) ?? new Set();
      set.add(listener);
      docListeners.set(type, set);
    },
    removeEventListener(type, listener) {
      docListeners.get(type)?.delete(listener);
    },
    emitKeydown(key) {
      for (const listener of docListeners.get("keydown") ?? []) {
        listener({ key });
      }
    },
    setActiveElement(value) {
      activeElement = value;
    },
    listenerCount(type) {
      return docListeners.get(type)?.size ?? 0;
    },
  };

  return { trigger, doc };
};

test("bindReleaseTooltip seeds initial :hover and activeElement so immediate Escape dismisses", () => {
  const hoveredEnv = createFakeTooltipEnv({ hovered: true });
  const unbindHovered = bindReleaseTooltip(hoveredEnv.trigger, hoveredEnv.doc);
  hoveredEnv.doc.emitKeydown("Escape");
  assert.equal(hoveredEnv.trigger.dataset.dismissed, "");

  hoveredEnv.trigger.setHovered(false);
  hoveredEnv.trigger.emit("pointerleave");
  assert.equal("dismissed" in hoveredEnv.trigger.dataset, false);
  unbindHovered();

  const focusedEnv = createFakeTooltipEnv({ focused: true });
  const unbindFocused = bindReleaseTooltip(focusedEnv.trigger, focusedEnv.doc);
  focusedEnv.doc.emitKeydown("Escape");
  assert.equal(focusedEnv.trigger.dataset.dismissed, "");

  focusedEnv.doc.setActiveElement(null);
  focusedEnv.trigger.emit("blur");
  assert.equal("dismissed" in focusedEnv.trigger.dataset, false);
  unbindFocused();
});

test("bindReleaseTooltip forwards DOM events, toggles dataset.dismissed, and cleans up", () => {
  const { trigger, doc } = createFakeTooltipEnv();
  const unbind = bindReleaseTooltip(trigger, doc);

  // Escape while closed does not set dismissed.
  doc.emitKeydown("Escape");
  assert.equal("dismissed" in trigger.dataset, false);

  // Non-Escape keys are ignored even while hovered.
  trigger.setHovered(true);
  trigger.emit("pointerenter");
  doc.emitKeydown("Enter");
  assert.equal("dismissed" in trigger.dataset, false);

  // Focus + hover + Escape keeps dismissed until both leave.
  doc.setActiveElement(trigger);
  trigger.emit("focus");
  doc.emitKeydown("Escape");
  assert.equal(trigger.dataset.dismissed, "");

  trigger.setHovered(false);
  trigger.emit("pointerleave");
  assert.equal(trigger.dataset.dismissed, "");

  doc.setActiveElement(null);
  trigger.emit("blur");
  assert.equal("dismissed" in trigger.dataset, false);

  // Cleanup removes all listeners.
  unbind();
  assert.equal(trigger.listenerCount("pointerenter"), 0);
  assert.equal(trigger.listenerCount("pointerleave"), 0);
  assert.equal(trigger.listenerCount("focus"), 0);
  assert.equal(trigger.listenerCount("blur"), 0);
  assert.equal(doc.listenerCount("keydown"), 0);
});

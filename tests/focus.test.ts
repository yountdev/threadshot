import assert from "node:assert/strict";
import { test } from "node:test";

import { findFocusTarget, focusFirst, modalDialog, restoreFocus, type Focusable } from "../src/lib/focus.ts";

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

test("modalDialog focuses fallback when opener disconnects before dialog close", () => {
  class FakeElement implements Focusable {
    isConnected = true;
    disabled = false;
    hidden = false;
    focused = 0;

    focus() {
      this.focused += 1;
    }
  }

  const prevHTMLElement = globalThis.HTMLElement;
  const prevDocument = globalThis.document;
  const opener = new FakeElement();
  const fallback = new FakeElement();
  const closeListeners = new Set<() => void>();

  const dialog = {
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      if (!this.open) {
        return;
      }
      this.open = false;
      for (const listener of [...closeListeners]) {
        listener();
      }
    },
    addEventListener(type: string, listener: () => void) {
      if (type === "close") {
        closeListeners.add(listener);
      }
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === "close") {
        closeListeners.delete(listener);
      }
    },
  };

  globalThis.HTMLElement = FakeElement as unknown as typeof HTMLElement;
  globalThis.document = { activeElement: opener } as unknown as Document;

  try {
    const cleanup = modalDialog({ fallback: () => fallback })(
      dialog as unknown as HTMLDialogElement
    );
    assert.equal(dialog.open, true);

    opener.isConnected = false;
    dialog.close();

    assert.equal(opener.focused, 0);
    assert.equal(fallback.focused, 1);

    cleanup();
    assert.equal(fallback.focused, 1);
  } finally {
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.document = prevDocument;
  }
});

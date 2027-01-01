import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dismissPopover,
  findFocusTarget,
  focusFirst,
  modalDialog,
  restoreFocus,
  type Focusable,
} from "../src/lib/focus.ts";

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
  const mounted = makeTarget("mounted");
  let current: ReturnType<typeof makeTarget> | null = null;
  const fallback = makeTarget("fallback");

  const target = await restoreFocus(
    [() => current, fallback],
    async () => {
      current = mounted;
    }
  );

  assert.equal(target, mounted);
  assert.equal(mounted.focused, 1);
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

type Listener = (event: unknown) => void;

class FakeNode {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly descendants = new Set<FakeNode>();

  append(child: FakeNode) {
    this.descendants.add(child);
    return child;
  }

  contains(target: unknown): boolean {
    return target === this || (target instanceof FakeNode && this.descendants.has(target));
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

const withPopoverHarness = async (
  run: (harness: {
    popover: FakeNode;
    inside: FakeNode;
    outside: FakeNode;
    doc: FakeNode & { activeElement: FakeNode | null; hasFocus: () => boolean };
    dismissed: boolean[];
    detach: () => void;
  }) => Promise<void> | void
) => {
  const globals = globalThis as Record<string, unknown>;
  const previousNode = globals.Node;
  const previousDocument = globals.document;

  const popover = new FakeNode();
  const inside = popover.append(new FakeNode());
  const outside = new FakeNode();
  const doc = Object.assign(new FakeNode(), {
    activeElement: outside as FakeNode | null,
    hasFocus: () => true,
  });

  globals.Node = FakeNode;
  globals.document = doc;

  const dismissed: boolean[] = [];
  const detach = dismissPopover((refocus) => {
    dismissed.push(refocus);
  })(popover as unknown as HTMLElement);

  try {
    await run({ popover, inside, outside, doc, dismissed, detach });
  } finally {
    detach();
    if (previousNode === undefined) {
      delete globals.Node;
    } else {
      globals.Node = previousNode;
    }
    if (previousDocument === undefined) {
      delete globals.document;
    } else {
      globals.document = previousDocument;
    }
  }
};

test("dismissPopover ignores focusout when relatedTarget is null or inside the popover", async () => {
  await withPopoverHarness(async ({ popover, inside, dismissed }) => {
    popover.dispatch("focusout", { relatedTarget: null });
    popover.dispatch("focusout", { relatedTarget: inside });
    popover.dispatch("focusout", { relatedTarget: popover });

    await Promise.resolve();
    assert.deepEqual(dismissed, []);
  });
});

test("dismissPopover dismisses without refocus on focusout to an outside node", async () => {
  await withPopoverHarness(({ popover, outside, dismissed }) => {
    popover.dispatch("focusout", { relatedTarget: outside });
    assert.deepEqual(dismissed, [false]);
  });
});

test("dismissPopover dismisses without refocus on outside pointerdown only", async () => {
  await withPopoverHarness(({ doc, inside, outside, dismissed }) => {
    doc.dispatch("pointerdown", { target: inside });
    assert.deepEqual(dismissed, []);

    doc.dispatch("pointerdown", { target: outside });
    assert.deepEqual(dismissed, [false]);
  });
});

test("dismissPopover dismisses with refocus on Escape keydown", async () => {
  await withPopoverHarness(({ doc, dismissed }) => {
    let prevented = 0;
    doc.dispatch("keydown", {
      key: "Enter",
      preventDefault() {
        prevented += 1;
      },
    });
    assert.deepEqual(dismissed, []);
    assert.equal(prevented, 0);

    doc.dispatch("keydown", {
      key: "Escape",
      preventDefault() {
        prevented += 1;
      },
    });
    assert.deepEqual(dismissed, [true]);
    assert.equal(prevented, 1);
  });
});

test("dismissPopover removes listeners on cleanup", async () => {
  await withPopoverHarness(({ popover, doc, outside, dismissed, detach }) => {
    detach();

    popover.dispatch("focusout", { relatedTarget: outside });
    doc.dispatch("pointerdown", { target: outside });
    doc.dispatch("keydown", { key: "Escape", preventDefault() {} });

    assert.deepEqual(dismissed, []);
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dismissPopover,
  findFocusTarget,
  focusFirst,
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

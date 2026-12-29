import assert from "node:assert/strict";
import { test } from "node:test";

import { imagesLoaded } from "../src/lib/imagesLoaded.ts";

class FakeMutationObserver {
  private readonly callback: () => void;
  private target: FakeNode | null = null;

  constructor(callback: () => void) {
    this.callback = callback;
  }

  observe(target: FakeNode) {
    this.target = target;
    target.observers.add(this.callback);
  }

  disconnect() {
    this.target?.observers.delete(this.callback);
    this.target = null;
  }
}

class FakeNode {
  pending = false;
  images: Array<{ complete: boolean; src: string; currentSrc: string; addEventListener: () => void }> = [];
  readonly observers = new Set<() => void>();

  setPending(value: boolean) {
    this.pending = value;
    for (const callback of this.observers) {
      callback();
    }
  }

  querySelector(selector: string) {
    if (selector === "[data-video-frame-pending]") {
      return this.pending ? {} : null;
    }
    return null;
  }

  querySelectorAll(selector: string) {
    return selector === "img" ? this.images : [];
  }
}

test("imagesLoaded waits past 400ms settle window until pending video frames clear", async () => {
  const previousObserver = globalThis.MutationObserver;
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = FakeMutationObserver;
  try {
    const node = new FakeNode();
    node.setPending(true);
    let resolved = false;

    const promise = imagesLoaded(node as unknown as HTMLElement, { waitMs: 2000, settleMs: 120 }).then(() => {
      resolved = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(resolved, false, "should still be waiting while video frame extraction is pending");

    node.images.push({
      complete: true,
      src: "data:image/jpeg;base64,abc",
      currentSrc: "data:image/jpeg;base64,abc",
      addEventListener: () => {},
    });
    node.setPending(false);

    await promise;
    assert.equal(resolved, true);
  } finally {
    (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = previousObserver;
  }
});

test("imagesLoaded stops waiting once the overall deadline expires", async () => {
  const previousObserver = globalThis.MutationObserver;
  (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = FakeMutationObserver;
  try {
    const node = new FakeNode();
    node.setPending(true);
    const started = performance.now();
    await imagesLoaded(node as unknown as HTMLElement, { waitMs: 120, settleMs: 50 });
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 100 && elapsed < 1000, `unexpected elapsed=${elapsed}`);
  } finally {
    (globalThis as unknown as { MutationObserver: unknown }).MutationObserver = previousObserver;
  }
});

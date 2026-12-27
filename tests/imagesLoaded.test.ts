import assert from "node:assert/strict";
import { test } from "node:test";

import { imagesLoaded, trackPendingImage } from "../src/lib/imagesLoaded.ts";

interface FakeImage {
  complete: boolean;
  listeners: Map<string, Set<() => void>>;
  addEventListener: (event: string, listener: () => void) => void;
  finish: (event?: "load" | "error") => void;
}

const makeImage = (complete: boolean): FakeImage => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    complete,
    listeners,
    addEventListener(event: string, listener: () => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    finish(event: "load" | "error" = "load") {
      this.complete = true;
      const set = listeners.get(event);
      if (set) {
        for (const listener of [...set]) {
          listener();
        }
        set.clear();
      }
    },
  };
};

const makeContainer = (images: FakeImage[] = []) => {
  const contained = new Set<unknown>(images);
  return {
    images,
    add(img: FakeImage) {
      images.push(img);
      contained.add(img);
    },
    node: {
      querySelectorAll: () => images,
      contains: (target: unknown) => contained.has(target),
    } as unknown as HTMLElement,
  };
};

test("imagesLoaded resolves immediately when container has zero images", async () => {
  const { node } = makeContainer();
  const start = performance.now();
  await imagesLoaded(node);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 10, `expected <10ms, got ${elapsed.toFixed(1)}ms`);
});

test("imagesLoaded resolves immediately when all images are already complete", async () => {
  const { node } = makeContainer([makeImage(true), makeImage(true)]);
  const start = performance.now();
  await imagesLoaded(node);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 10, `expected <10ms without artificial sleep, got ${elapsed.toFixed(1)}ms`);
});

test("imagesLoaded waits for incomplete images to load or error", async () => {
  const first = makeImage(false);
  const second = makeImage(false);
  const { node } = makeContainer([first, second]);

  let settled = false;
  const wait = imagesLoaded(node).then(() => {
    settled = true;
  });

  await Promise.resolve();
  assert.equal(settled, false);

  first.finish("load");
  await Promise.resolve();
  assert.equal(settled, false);

  second.finish("error");
  await wait;
  assert.equal(settled, true);
});

test("imagesLoaded waits for tracked video frame swaps and newly added images", async () => {
  const container = makeContainer();
  let resolveSwap!: () => void;
  const swap = new Promise<void>((resolve) => {
    resolveSwap = resolve;
  });
  trackPendingImage(swap);

  let settled = false;
  const wait = imagesLoaded(container.node).then(() => {
    settled = true;
  });

  await Promise.resolve();
  assert.equal(settled, false);

  const replacement = makeImage(false);
  container.add(replacement);
  resolveSwap();

  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false);

  replacement.finish("load");
  await wait;
  assert.equal(settled, true);
});

test("trackPendingImage cleans up after rejection so subsequent calls do not stall", async () => {
  const container = makeContainer();
  const failing = Promise.reject(new Error("video decode failed"));
  failing.catch(() => {});
  trackPendingImage(failing);

  await imagesLoaded(container.node);

  const start = performance.now();
  await imagesLoaded(container.node);
  assert.ok(performance.now() - start < 10);
});

test("imagesLoaded respects timeoutMs when an image or video swap hangs", async () => {
  const { node } = makeContainer([makeImage(false)]);
  const start = performance.now();
  await imagesLoaded(node, 25);
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 20 && elapsed < 200, `expected ~25ms timeout, got ${elapsed.toFixed(1)}ms`);
});

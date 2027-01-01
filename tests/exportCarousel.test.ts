import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampSlideIndex,
  createCarouselScrollController,
  SCROLL_ARRIVAL_TOLERANCE_PX,
  slideIndexFromScroll,
  type CarouselTimer,
} from "../src/lib/exportCarousel.ts";

interface FakeTimerHost {
  scheduled: Map<number, () => void>;
  cleared: number[];
  setTimer: (callback: () => void, ms: number) => CarouselTimer;
  clearTimer: (timer: CarouselTimer) => void;
  fireAll: () => void;
}

const createFakeTimers = (): FakeTimerHost => {
  let nextId = 1;
  const scheduled = new Map<number, () => void>();
  const cleared: number[] = [];

  return {
    scheduled,
    cleared,
    setTimer(callback) {
      const id = nextId++;
      scheduled.set(id, callback);
      return id;
    },
    clearTimer(timer) {
      const id = Number(timer);
      if (scheduled.delete(id)) {
        cleared.push(id);
      }
    },
    fireAll() {
      const callbacks = [...scheduled.values()];
      scheduled.clear();
      for (const callback of callbacks) {
        callback();
      }
    },
  };
};

test("rapid goTo stepping keeps currentIndex stable across intermediate smooth-scroll frames", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  const step = 400;
  const count = 4;
  let currentIndex = 0;
  let scrollLeft = 0;

  const goTo = (nextIndex: number) => {
    currentIndex = clampSlideIndex(nextIndex, count);
    guard.startProgrammaticScroll(scrollLeft, currentIndex * step, "smooth");
  };

  const onScroll = (nextScrollLeft: number) => {
    scrollLeft = nextScrollLeft;
    if (!guard.shouldSyncOnScroll(scrollLeft)) {
      return;
    }
    const synced = slideIndexFromScroll(scrollLeft, step, count);
    if (synced !== null) {
      currentIndex = synced;
    }
  };

  // Step 0 -> 1, early frame at 40px must not revert currentIndex back to 0.
  goTo(currentIndex + 1);
  assert.equal(currentIndex, 1);
  assert.equal(guard.isLocked, true);

  onScroll(40);
  assert.equal(currentIndex, 1);
  assert.equal(guard.isLocked, true);

  // Rapid second step 1 -> 2 before first animation finishes.
  goTo(currentIndex + 1);
  assert.equal(currentIndex, 2);
  assert.equal(guard.pendingTarget, 800);
  assert.equal(timers.cleared.length, 1);

  // Intermediate frames along the way to 800px are suppressed.
  onScroll(180);
  assert.equal(currentIndex, 2);
  onScroll(400);
  assert.equal(currentIndex, 2);
  onScroll(620);
  assert.equal(currentIndex, 2);

  // Arriving within 2px of target releases the lock and preserves currentIndex.
  onScroll(800 - SCROLL_ARRIVAL_TOLERANCE_PX);
  assert.equal(currentIndex, 2);
  assert.equal(guard.isLocked, false);
  assert.equal(timers.scheduled.size, 0);

  // Subsequent manual scrolling syncs currentIndex normally.
  onScroll(400);
  assert.equal(currentIndex, 1);
  onScroll(1200);
  assert.equal(currentIndex, 3);
});

test("scrollend releases the lock and allows syncing to the resting slide", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  guard.startProgrammaticScroll(0, 800, "smooth");
  assert.equal(guard.shouldSyncOnScroll(200), false);
  assert.equal(guard.isLocked, true);

  assert.equal(guard.finishProgrammaticScroll(), true);
  assert.equal(guard.isLocked, false);
  assert.equal(timers.scheduled.size, 0);

  // Calling scrollend again when unlocked is a no-op.
  assert.equal(guard.finishProgrammaticScroll(), false);
  assert.equal(guard.shouldSyncOnScroll(400), true);
});

test("fallback timer releases lock when scrollend is unsupported and target is not reached within 2px", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  guard.startProgrammaticScroll(0, 800, "smooth");
  assert.equal(guard.shouldSyncOnScroll(795), false);
  assert.equal(guard.isLocked, true);

  timers.fireAll();
  assert.equal(guard.isLocked, false);
  assert.equal(guard.shouldSyncOnScroll(400), true);
});

test("prefers-reduced-motion auto scroll clears lock immediately", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  guard.startProgrammaticScroll(0, 800, "smooth");
  assert.equal(guard.isLocked, true);

  guard.startProgrammaticScroll(0, 400, "auto");
  assert.equal(guard.isLocked, false);
  assert.equal(timers.scheduled.size, 0);
  assert.equal(guard.shouldSyncOnScroll(400), true);
});

test("smooth scroll to already-aligned offset does not engage lock", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  guard.startProgrammaticScroll(400, 401, "smooth");
  assert.equal(guard.isLocked, false);
  assert.equal(timers.scheduled.size, 0);
});

test("reset clears pending lock and timer on export change or unmount", () => {
  const timers = createFakeTimers();
  const guard = createCarouselScrollController({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  guard.startProgrammaticScroll(0, 800, "smooth");
  assert.equal(guard.isLocked, true);
  assert.equal(timers.scheduled.size, 1);

  guard.reset();
  assert.equal(guard.isLocked, false);
  assert.equal(timers.scheduled.size, 0);
  assert.equal(timers.cleared.length, 1);
});

test("slideIndexFromScroll computes clamped manual slide index", () => {
  assert.equal(slideIndexFromScroll(0, 400, 3), 0);
  assert.equal(slideIndexFromScroll(210, 400, 3), 1);
  assert.equal(slideIndexFromScroll(9999, 400, 3), 2);
  assert.equal(slideIndexFromScroll(-50, 400, 3), 0);
  assert.equal(slideIndexFromScroll(400, 0, 3), null);
  assert.equal(slideIndexFromScroll(400, 400, 1), null);
});

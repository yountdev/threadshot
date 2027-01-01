export const SCROLL_ARRIVAL_TOLERANCE_PX = 2;
export const SCROLL_LOCK_TIMEOUT_MS = 600;

export type CarouselTimer = ReturnType<typeof setTimeout> | number;

export interface CarouselScrollControllerOptions {
  tolerancePx?: number;
  timeoutMs?: number;
  setTimer?: (callback: () => void, ms: number) => CarouselTimer;
  clearTimer?: (timer: CarouselTimer) => void;
}

export interface CarouselScrollController {
  readonly isLocked: boolean;
  readonly pendingTarget: number | null;
  startProgrammaticScroll: (
    currentScrollLeft: number,
    targetLeft: number,
    behavior: ScrollBehavior,
  ) => void;
  shouldSyncOnScroll: (scrollLeft: number) => boolean;
  finishProgrammaticScroll: () => boolean;
  reset: () => void;
}

export const clampSlideIndex = (index: number, count: number): number =>
  count <= 0 ? 0 : Math.max(0, Math.min(count - 1, index));

export const slideIndexFromScroll = (
  scrollLeft: number,
  step: number,
  count: number,
): number | null => {
  if (count < 2 || step <= 0) {
    return null;
  }
  return clampSlideIndex(Math.round(scrollLeft / step), count);
};

export const createCarouselScrollController = (
  options: CarouselScrollControllerOptions = {},
): CarouselScrollController => {
  const tolerancePx = options.tolerancePx ?? SCROLL_ARRIVAL_TOLERANCE_PX;
  const timeoutMs = options.timeoutMs ?? SCROLL_LOCK_TIMEOUT_MS;
  const setTimer =
    options.setTimer ?? ((callback: () => void, ms: number) => globalThis.setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ?? ((handle: CarouselTimer) => globalThis.clearTimeout(handle));

  let pendingTarget: number | null = null;
  let timer: CarouselTimer | null = null;

  const clearPendingTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const reset = () => {
    clearPendingTimer();
    pendingTarget = null;
  };

  return {
    get isLocked() {
      return pendingTarget !== null;
    },
    get pendingTarget() {
      return pendingTarget;
    },
    startProgrammaticScroll(currentScrollLeft, targetLeft, behavior) {
      clearPendingTimer();
      if (behavior !== "smooth" || Math.abs(currentScrollLeft - targetLeft) <= tolerancePx) {
        pendingTarget = null;
        return;
      }
      pendingTarget = targetLeft;
      timer = setTimer(() => {
        timer = null;
        pendingTarget = null;
      }, timeoutMs);
    },
    shouldSyncOnScroll(scrollLeft) {
      if (pendingTarget === null) {
        return true;
      }
      if (Math.abs(scrollLeft - pendingTarget) <= tolerancePx) {
        reset();
      }
      return false;
    },
    finishProgrammaticScroll() {
      if (pendingTarget === null) {
        return false;
      }
      reset();
      return true;
    },
    reset,
  };
};

import { tick } from "svelte";

export interface Focusable {
  isConnected?: boolean;
  disabled?: boolean;
  hidden?: boolean | string;
  focus(): void;
}

export type FocusCandidate<T extends Focusable = Focusable> =
  | T
  | null
  | undefined
  | (() => T | null | undefined);

// Picks the first connected, enabled, visible focus target from an ordered list.
export const findFocusTarget = (
  candidates: Iterable<FocusCandidate>
): Focusable | null => {
  for (const candidate of candidates) {
    const element = typeof candidate === "function" ? candidate() : candidate;
    if (!element) {
      continue;
    }
    if (element.isConnected === false || element.disabled || element.hidden) {
      continue;
    }
    return element;
  }
  return null;
};

export const focusFirst = (
  candidates: Iterable<FocusCandidate>
): Focusable | null => {
  const target = findFocusTarget(candidates);
  target?.focus();
  return target;
};

// Waits for Svelte DOM updates (tick) and focuses the first connected target.
export const restoreFocus = async (
  candidates: Iterable<FocusCandidate>,
  wait: () => Promise<void> = tick
): Promise<Focusable | null> => {
  await wait();
  return focusFirst(candidates);
};

export const focusOnMount = (node: HTMLElement) => {
  node.focus();
};

export interface ModalDialogOptions {
  fallback?: FocusCandidate;
  initialFocus?: FocusCandidate;
}

// Svelte 5 {@attach} helper for native <dialog> modals: records the opener
// before showModal(), closes through dialog.close(), and explicitly restores
// focus to the opener (or fallback) when closed or unmounted.
export const modalDialog = (options: ModalDialogOptions = {}) => {
  return (dialog: HTMLDialogElement) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let restored = false;

    const restore = () => {
      if (restored) {
        return;
      }
      restored = true;
      focusFirst([opener, options.fallback]);
    };

    if (!dialog.open) {
      dialog.showModal();
    }
    if (options.initialFocus) {
      focusFirst([options.initialFocus]);
    }

    const onClose = () => {
      restore();
    };
    dialog.addEventListener("close", onClose);

    return () => {
      dialog.removeEventListener("close", onClose);
      if (dialog.open) {
        dialog.close();
      }
      restore();
    };
  };
};

// Svelte 5 {@attach} helper for floating popovers: closes when focus leaves
// the container, on Escape, or on outside pointer interaction.
export const dismissPopover = (onDismiss: (refocus: boolean) => void) => {
  return (node: HTMLElement) => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && node.contains(event.target))) {
        onDismiss(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss(true);
      }
    };
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node) {
        if (!node.contains(next)) {
          onDismiss(false);
        }
      } else {
        queueMicrotask(() => {
          if (document.hasFocus() && !node.contains(document.activeElement)) {
            onDismiss(false);
          }
        });
      }
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    node.addEventListener("focusout", onFocusOut);

    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      node.removeEventListener("focusout", onFocusOut);
    };
  };
};

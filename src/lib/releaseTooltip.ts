export interface ReleaseTooltipState {
  hovered: boolean;
  focused: boolean;
  dismissed: boolean;
}

export type ReleaseTooltipEvent =
  | "pointerenter"
  | "pointerleave"
  | "focus"
  | "blur"
  | "escape";

export interface InitialReleaseTooltipOptions {
  hovered?: boolean;
  focused?: boolean;
}

export interface ReleaseTooltipTrigger {
  readonly dataset: DOMStringMap | Record<string, string | undefined>;
  matches(selector: string): boolean;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface ReleaseTooltipDocument {
  readonly activeElement: unknown;
  addEventListener(type: string, listener: (event: { key: string }) => void): void;
  removeEventListener(type: string, listener: (event: { key: string }) => void): void;
}

export const initialReleaseTooltipState = (
  initial: InitialReleaseTooltipOptions = {},
): ReleaseTooltipState => ({
  hovered: initial.hovered ?? false,
  focused: initial.focused ?? false,
  dismissed: false,
});

export const isReleaseTooltipOpen = (state: ReleaseTooltipState): boolean =>
  (state.hovered || state.focused) && !state.dismissed;

export const transitionReleaseTooltip = (
  state: ReleaseTooltipState,
  event: ReleaseTooltipEvent,
): ReleaseTooltipState => {
  switch (event) {
    case "pointerenter":
      return { ...state, hovered: true };
    case "pointerleave":
      return {
        ...state,
        hovered: false,
        dismissed: state.focused ? state.dismissed : false,
      };
    case "focus":
      return { ...state, focused: true };
    case "blur":
      return {
        ...state,
        focused: false,
        dismissed: state.hovered ? state.dismissed : false,
      };
    case "escape":
      return isReleaseTooltipOpen(state) ? { ...state, dismissed: true } : state;
  }
};

export const bindReleaseTooltip = (
  trigger: ReleaseTooltipTrigger,
  doc: ReleaseTooltipDocument = document,
): (() => void) => {
  let state = initialReleaseTooltipState({
    hovered: trigger.matches(":hover"),
    focused: doc.activeElement === trigger,
  });

  const sync = () => {
    if (state.dismissed) {
      trigger.dataset.dismissed = "";
    } else {
      delete trigger.dataset.dismissed;
    }
  };

  const dispatch = (event: ReleaseTooltipEvent) => {
    state = transitionReleaseTooltip(state, event);
    sync();
  };

  const onPointerEnter = () => dispatch("pointerenter");
  const onPointerLeave = () => dispatch("pointerleave");
  const onFocus = () => dispatch("focus");
  const onBlur = () => dispatch("blur");
  const onKeyDown = (event: { key: string }) => {
    if (event.key !== "Escape") {
      return;
    }
    if (!state.hovered && trigger.matches(":hover")) {
      state = transitionReleaseTooltip(state, "pointerenter");
    }
    if (!state.focused && doc.activeElement === trigger) {
      state = transitionReleaseTooltip(state, "focus");
    }
    dispatch("escape");
  };

  trigger.addEventListener("pointerenter", onPointerEnter);
  trigger.addEventListener("pointerleave", onPointerLeave);
  trigger.addEventListener("focus", onFocus);
  trigger.addEventListener("blur", onBlur);
  doc.addEventListener("keydown", onKeyDown);

  return () => {
    trigger.removeEventListener("pointerenter", onPointerEnter);
    trigger.removeEventListener("pointerleave", onPointerLeave);
    trigger.removeEventListener("focus", onFocus);
    trigger.removeEventListener("blur", onBlur);
    doc.removeEventListener("keydown", onKeyDown);
  };
};

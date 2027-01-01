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

export const initialReleaseTooltipState = (): ReleaseTooltipState => ({
  hovered: false,
  focused: false,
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

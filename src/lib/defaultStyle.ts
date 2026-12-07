import { describeStyle, isDefaultStyle, normalizeStyle } from "./styleCode.ts";
import { BUILT_IN_STYLES, findStyle, pickStyleSettings, type StylePreset } from "./stylePresets.ts";

// How Settings names the account's default style: a style it matches, or a
// short description of how it looks.
export const defaultStyleSummary = (
  settings: Record<string, unknown> | null,
  savedStyles: readonly StylePreset[] = []
): { name: string; isCustom: boolean } => {
  const style = normalizeStyle(settings ?? {});
  if (!settings || isDefaultStyle(style)) {
    return { name: "Classic", isCustom: false };
  }
  const match = findStyle(pickStyleSettings(style), [...savedStyles, ...BUILT_IN_STYLES]);
  if (match) {
    return { name: match.name, isCustom: true };
  }
  return { name: describeStyle(style).slice(0, 2).join(", "), isCustom: true };
};

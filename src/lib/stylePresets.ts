import type { SavedOption } from "./savedOptions";
import { normalizeStyle, STYLE_DEFAULTS } from "./styleCode.ts";

// The settings a style sets. Content choices (comment counts, sort, post body)
// and privacy (redaction) are left alone, so a switch never un-redacts a post.
export const STYLE_KEYS = [
  "theme",
  "showLogo",
  "showSubredditIcon",
  "showProfileIcons",
  "showXProfileIcons",
  "showDate",
  "timeDisplay",
  "frameEnabled",
  "framePreset",
  "frameBackground",
  "frameColor",
  "framePadding",
  "frameRadius",
  "frameShadow",
  "frameBlur",
  "frameDim",
] as const satisfies readonly SavedOption[];
export type StyleKey = (typeof STYLE_KEYS)[number];
export type StyleSettings = Record<StyleKey, string | number | boolean>;

// A named style. Built-in ones ship with the site; saved ones come from an
// account and use the same shape.
export interface StylePreset {
  id: string;
  name: string;
  settings: StyleSettings;
  // Drawn on the picker's tile: the frame's background and the card's theme.
  swatch: { background: string; card: "light" | "dark"; isFramed: boolean; isBare: boolean };
}

export const pickStyleSettings = (source: Record<string, unknown>) =>
  Object.fromEntries(
    STYLE_KEYS.filter((key) => key in source).map((key) => [key, source[key]])
  ) as Partial<StyleSettings>;

// The editor's own defaults, so Classic is what a fresh editor shows.
const BASE = pickStyleSettings(STYLE_DEFAULTS) as StyleSettings;

const preset = (
  id: string,
  name: string,
  changes: Partial<StyleSettings>
): StylePreset => {
  const settings = { ...BASE, ...changes };
  return {
    id,
    name,
    settings,
    swatch: {
      background: settings.frameEnabled
        ? settings.frameBackground === "blur"
          ? "linear-gradient(160deg, #8a9aa8, #3a444d)"
          : String(settings.frameColor)
        : "#e9edf0",
      card: settings.theme === "dark" ? "dark" : "light",
      isFramed: Boolean(settings.frameEnabled),
      isBare: !settings.showDate && !settings.showXProfileIcons,
    },
  };
};

// An account's saved style. Its settings come from the server, so they are
// checked the same way a style link is before they reach a tile or the editor.
export const savedStylePreset = (
  id: string,
  name: string,
  settings: Record<string, unknown>
): StylePreset => preset(`saved:${id}`, name, pickStyleSettings(normalizeStyle(settings)));

export const BUILT_IN_STYLES: readonly StylePreset[] = [
  preset("classic", "Classic", {}),
  preset("dark", "Dark", { theme: "dark" }),
  preset("minimal", "Minimal", {
    showXProfileIcons: false,
    showDate: false,
    timeDisplay: "off",
  }),
  preset("sunset", "Sunset", { frameEnabled: true, framePreset: "instagram" }),
  preset("midnight", "Midnight", {
    theme: "dark",
    frameEnabled: true,
    framePreset: "fit",
    frameColor: "linear-gradient(135deg, #2b2e4a, #0f1419)",
    framePadding: 48,
  }),
  preset("paper", "Paper", {
    frameEnabled: true,
    framePreset: "fit",
    frameColor: "#e9edf0",
    framePadding: 24,
    frameRadius: 8,
    frameShadow: false,
  }),
  preset("story", "Story", {
    theme: "dark",
    frameEnabled: true,
    framePreset: "story",
    frameBackground: "blur",
    frameColor: "#0f1419",
    frameBlur: 40,
    frameDim: 40,
  }),
  preset("ocean", "Ocean", {
    frameEnabled: true,
    framePreset: "x",
    frameColor: "linear-gradient(135deg, #42c3f7, #2b5fd9)",
    framePadding: 40,
  }),
];

// Settings that don't show change nothing, so they don't break a match:
// with the frame off, its color and size don't matter.
const isUnseen = (key: StyleKey, current: Partial<StyleSettings>) =>
  key.startsWith("frame") && key !== "frameEnabled" && current.frameEnabled === false;

export const matchesStyle = (
  current: Partial<StyleSettings>,
  style: StylePreset
) =>
  STYLE_KEYS.every(
    (key) =>
      (isUnseen(key, current) && style.settings.frameEnabled === false) ||
      current[key] === style.settings[key]
  );

// The first style the editor's settings match, or undefined once edited.
export const findStyle = (
  current: Partial<StyleSettings>,
  styles: readonly StylePreset[]
) => styles.find((style) => matchesStyle(current, style));

// Keeps the frame settings so turning the frame back on finds them as left.
export const styleChanges = (style: StylePreset): Partial<StyleSettings> => {
  if (style.settings.frameEnabled) {
    return { ...style.settings };
  }
  return Object.fromEntries(
    STYLE_KEYS.filter((key) => !key.startsWith("frame") || key === "frameEnabled").map(
      (key) => [key, style.settings[key]]
    )
  ) as Partial<StyleSettings>;
};

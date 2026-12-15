// A style is the editor's saved options. A style link carries one in its path,
// /style/<code>, so it needs no storage. The code is "1" (the format) followed
// by base64url JSON of only the options that differ from the editor's own
// defaults; anything missing or invalid decodes to its default.
import { FRAME_PRESETS, FRAME_SWATCHES, presetById } from "./frame.ts";
import { SAVED_OPTIONS, type SavedOption } from "./savedOptions.ts";

type Rule =
  | { kind: "boolean"; value: boolean }
  | { kind: "int"; value: number; min: number; max: number }
  | { kind: "choice"; value: string; choices: readonly string[] }
  | { kind: "color"; value: string };

const flag = (value: boolean): Rule => ({ kind: "boolean", value });
const int = (value: number, min: number, max: number): Rule => ({ kind: "int", value, min, max });
const choice = (value: string, choices: readonly string[]): Rule => ({
  kind: "choice",
  value,
  choices,
});

// The editor starts from these values (editor.svelte.ts reads STYLE_DEFAULTS),
// and so does the Classic style. Ranges match the controls.
const STYLE_RULES: Record<SavedOption, Rule> = {
  theme: choice("light", ["light", "dark"]),
  hideWatermark: flag(false),
  imageColumns: int(3, 1, 50),
  postBody: choice("full", ["full", "snippet", "off"]),
  isCensorUsernames: flag(false),
  isCensorSubreddits: flag(false),
  redactStyle: choice("box", ["box", "scribble", "hide"]),
  hidePostTags: flag(false),
  hideUserFlair: flag(false),
  showSubredditIcon: flag(false),
  showProfileIcons: flag(false),
  showXProfileIcons: flag(true),
  xInlineNames: choice("both", ["both", "name", "handle"]),
  showParentPost: flag(true),
  showFullText: flag(true),
  showCommunityNote: flag(true),
  showXReplies: flag(false),
  xReplyCount: int(2, 1, 20),
  xReplySort: choice("top", ["top", "likes", "new"]),
  showLogo: flag(false),
  hideBots: flag(true),
  showComments: flag(true),
  topLevelComments: int(2, 0, 50),
  commentReplies: int(1, 0, 50),
  replyDepth: int(3, 0, 50),
  commentSort: choice("best", ["best", "top", "controversial", "old"]),
  showDate: flag(true),
  dateFormat: choice("short", ["ago", "short", "long", "us", "world", "iso"]),
  timeDisplay: choice("today", ["today", "always", "off"]),
  timeFormat: choice("12h", ["12h", "24h"]),
  frameEnabled: flag(false),
  framePreset: choice(
    "instagram",
    FRAME_PRESETS.map((preset) => preset.id)
  ),
  frameBackground: choice("color", ["color", "blur"]),
  frameColor: { kind: "color", value: "linear-gradient(135deg, #ff9a5a, #ff4f81)" },
  framePadding: int(32, 0, 160),
  frameRadius: int(16, 0, 40),
  frameShadow: flag(true),
  frameBlur: int(24, 4, 60),
  frameDim: int(20, 0, 80),
  cardWidth: choice("auto", ["auto", "narrow", "medium", "wide"]),
  splitLongPosts: flag(false),
};

export type Style = Record<SavedOption, string | number | boolean>;

export const STYLE_DEFAULTS = Object.fromEntries(
  SAVED_OPTIONS.map((key) => [key, STYLE_RULES[key].value])
) as Style;

// Frame colors are a swatch or a plain hex color, never arbitrary CSS, since a
// link from anyone ends up in a style attribute.
const isFrameColor = (value: string) =>
  /^#[0-9a-f]{6}$/i.test(value) || FRAME_SWATCHES.some((swatch) => swatch.value === value);

const isValid = (rule: Rule, value: unknown) => {
  switch (rule.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "int":
      return Number.isInteger(value) && (value as number) >= rule.min && (value as number) <= rule.max;
    case "choice":
      return typeof value === "string" && rule.choices.includes(value);
    case "color":
      return typeof value === "string" && isFrameColor(value);
  }
};

export const isValidStyleOption = (key: SavedOption, value: unknown): boolean =>
  Object.hasOwn(STYLE_RULES, key) && isValid(STYLE_RULES[key], value);

// Every option, valid, with defaults filling the gaps.
export const normalizeStyle = (input: Record<string, unknown>): Style => {
  const style = { ...STYLE_DEFAULTS };
  for (const key of SAVED_OPTIONS) {
    if (isValid(STYLE_RULES[key], input[key])) {
      style[key] = input[key] as Style[SavedOption];
    }
  }
  return style;
};

const FORMAT = "1";
// Far above any real style; a longer path is not worth parsing.
const MAX_CODE_LENGTH = 2000;

const toBase64Url = (text: string) =>
  btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export const encodeStyle = (input: Record<string, unknown>): string => {
  const style = normalizeStyle(input);
  const changed = Object.fromEntries(
    SAVED_OPTIONS.filter((key) => style[key] !== STYLE_DEFAULTS[key]).map((key) => [
      key,
      style[key],
    ])
  );
  return FORMAT + toBase64Url(JSON.stringify(changed));
};

// Null when the code is not a style code at all.
export const decodeStyle = (code: string): Style | null => {
  if (!code.startsWith(FORMAT) || code.length > MAX_CODE_LENGTH) {
    return null;
  }
  const body = code.slice(FORMAT.length);
  if (!/^[A-Za-z0-9_-]*$/.test(body)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/")));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return normalizeStyle(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
};

export const stylePath = (style: Record<string, unknown>) => `/style/${encodeStyle(style)}`;

export const isDefaultStyle = (style: Style) =>
  SAVED_OPTIONS.every((key) => style[key] === STYLE_DEFAULTS[key]);

// A few words on how the style looks, for the style link's page.
export const describeStyle = (style: Style): string[] => {
  const lines = [style.theme === "dark" ? "Dark card" : "Light card"];
  if (style.frameEnabled) {
    const preset = presetById(String(style.framePreset)).text;
    const swatch = FRAME_SWATCHES.find((item) => item.value === style.frameColor);
    const background =
      style.frameBackground === "blur" ? "blurred picture" : (swatch?.name ?? String(style.frameColor));
    lines.push(`${preset} frame, ${background}`);
  } else {
    lines.push("No frame");
  }
  if (style.isCensorUsernames || style.isCensorSubreddits) {
    lines.push("Names hidden");
  }
  const changed = SAVED_OPTIONS.filter((key) => style[key] !== STYLE_DEFAULTS[key]).length;
  lines.push(changed === 1 ? "1 setting changed from the defaults" : `${changed} settings changed from the defaults`);
  return lines;
};

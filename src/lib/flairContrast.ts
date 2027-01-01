import type { RedditFlair } from "../types/reddit";

const DARK_TEXT = "#0a0a0a";
const LIGHT_TEXT = "#ffffff";

const srgbToLinear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const relativeLuminance = (red: number, green: number, blue: number) =>
  0.2126 * srgbToLinear(red) +
  0.7152 * srgbToLinear(green) +
  0.0722 * srgbToLinear(blue);

const DARK_TEXT_LUMINANCE = relativeLuminance(10, 10, 10);

const parseHexColor = (value: string): [number, number, number] | null => {
  const hex = value.trim().replace(/^#/, "");
  if (/^[\da-f]{3}$/i.test(hex)) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  if (/^[\da-f]{6}$/i.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
};

// Choose a readable flair foreground color, honoring explicit light/dark hints
// and computing luminance contrast when Reddit omits textColor.
export const flairTextColor = (
  flair: Pick<RedditFlair, "backgroundColor" | "textColor">
): string => {
  const background = flair.backgroundColor?.trim();
  if (!background || background.toLowerCase() === "transparent") {
    return "var(--ap-text)";
  }
  if (flair.textColor === "light") {
    return LIGHT_TEXT;
  }
  if (flair.textColor === "dark") {
    return DARK_TEXT;
  }
  const rgb = parseHexColor(background);
  if (!rgb) {
    return DARK_TEXT;
  }
  const luminance = relativeLuminance(...rgb);
  const lightContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / (DARK_TEXT_LUMINANCE + 0.05);
  return lightContrast >= darkContrast ? LIGHT_TEXT : DARK_TEXT;
};

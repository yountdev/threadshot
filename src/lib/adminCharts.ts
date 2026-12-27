// Shared helpers for admin charts: period labels, accessible color/pattern
// series definitions, and WCAG relative luminance contrast checks.

export type ChartPeriod = "day" | "week";
export type ChartPattern = "solid" | "diagonal" | "dots" | "crosshatch";

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  pattern?: ChartPattern;
}

const nf = new Intl.NumberFormat("en-US");

export function periodLabels(
  label: string,
  period: ChartPeriod,
  count: number,
  total: number,
  max: number
) {
  const isWeek = period === "week";
  const singular = isWeek ? "week" : "day";
  const plural = isWeek ? "weeks" : "days";
  const columnHeader = isWeek ? "Week" : "Day";
  return {
    summary: `${label}: ${nf.format(Math.round(total))} in total, ${count} ${plural}, busiest ${singular} ${nf.format(Math.round(max))}.`,
    caption: `${label} per ${singular}`,
    columnHeader,
  };
}

// High-contrast (>= 3:1 on #ffffff) colors paired with distinct patterns so
// stacked segments remain distinguishable without relying on color alone.
export const EXPORT_FORMAT_SERIES: readonly ChartSeries[] = [
  { key: "png", label: "PNG", color: "#0f1419", pattern: "solid" },
  { key: "gif", label: "GIF", color: "#bf3b0f", pattern: "diagonal" },
  { key: "mp4", label: "MP4", color: "#1d5fa7", pattern: "dots" },
  { key: "gif-video", label: "GIF from video", color: "#576574", pattern: "crosshatch" },
];

export const ANIMATED_SERIES: readonly ChartSeries[] = [
  { key: "granted", label: "Granted", color: "#0f1419", pattern: "solid" },
  { key: "refused", label: "Refused", color: "#bf3b0f", pattern: "diagonal" },
];

function linearChannel(hexByte: string) {
  const srgb = parseInt(hexByte, 16) / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const red = linearChannel(clean.slice(0, 2));
  const green = linearChannel(clean.slice(2, 4));
  const blue = linearChannel(clean.slice(4, 6));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

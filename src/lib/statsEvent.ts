// Anonymous usage counts (Workers Analytics Engine, dataset threadshot_events).
// Every field is a fixed word from these lists, so nothing free-form from a
// browser is ever stored. Shared by the page (src/lib/stats.ts) and the Worker
// (src/pages/api/stats.ts, src/server/stats.ts).

import { BUILT_IN_STYLES } from "./stylePresets.ts";
import { FRAME_PRESETS } from "./frame.ts";

export const FORMATS = ["png", "gif", "mp4", "gif-video"] as const;
export const SOURCES = ["x", "reddit", "hn", "bsky", "mastodon", "sample"] as const;
export const OUTCOMES = ["ok", "error", "cancelled"] as const;
export const REASONS = [
  "none",
  "render",
  "video-length",
  "limit",
  "signin",
  "share-failed",
  "other",
] as const;
export const DELIVERIES = ["download", "share", "share-fallback", "none"] as const;
export const STYLES = [...BUILT_IN_STYLES.map((style) => style.id), "saved", "custom"] as const;
export const FRAMES = ["off", ...FRAME_PRESETS.map((preset) => preset.id)] as const;
export const DEVICES = ["touch", "desktop"] as const;
export const ANIMATED_RESULTS = ["granted", "signin", "account", "site"] as const;
export const LOAD_SOURCES = ["x", "reddit", "hn", "bsky", "mastodon"] as const;

export type ExportFormat = (typeof FORMATS)[number];
export type StatsSource = (typeof SOURCES)[number];
export type ExportOutcome = (typeof OUTCOMES)[number];
export type ExportReason = (typeof REASONS)[number];
export type ExportDelivery = (typeof DELIVERIES)[number];
export type ExportDevice = (typeof DEVICES)[number];
export type AnimatedResult = (typeof ANIMATED_RESULTS)[number];
export type LoadSource = (typeof LOAD_SOURCES)[number];

export interface ExportEvent {
  format: ExportFormat;
  source: StatsSource;
  outcome: ExportOutcome;
  reason: ExportReason;
  delivery: ExportDelivery;
  style: string;
  frame: string;
  signedIn: boolean;
  device: ExportDevice;
  seconds: number;
}

// The longest render worth telling apart; slower ones count as this.
export const MAX_SECONDS = 120;

export const roundSeconds = (seconds: number) =>
  Number.isFinite(seconds) && seconds > 0
    ? Math.min(MAX_SECONDS, Math.round(seconds * 2) / 2)
    : 0;

const pick = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : null;

// The event a browser sent, or null if any field is missing or off-list.
export const parseExportEvent = (body: unknown): ExportEvent | null => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const raw = body as Record<string, unknown>;
  const format = pick(FORMATS, raw.format);
  const source = pick(SOURCES, raw.source);
  const outcome = pick(OUTCOMES, raw.outcome);
  const reason = pick(REASONS, raw.reason);
  const delivery = pick(DELIVERIES, raw.delivery);
  const style = pick(STYLES, raw.style);
  const frame = pick(FRAMES, raw.frame);
  const device = pick(DEVICES, raw.device);
  const signedIn = typeof raw.signedIn === "boolean" ? raw.signedIn : null;
  const seconds = typeof raw.seconds === "number" ? roundSeconds(raw.seconds) : null;
  if (
    !format ||
    !source ||
    !outcome ||
    !reason ||
    !delivery ||
    !style ||
    !frame ||
    !device ||
    signedIn === null ||
    seconds === null
  ) {
    return null;
  }
  return { format, source, outcome, reason, delivery, style, frame, signedIn, device, seconds };
};

// What Analytics Engine stores. Slot order is the schema the admin queries
// read, so never reorder: add new blobs at the end.
export interface DataPoint {
  indexes: [string];
  blobs: string[];
  doubles: number[];
}

// double2 is the weight: 1 in `sample` events is sent, so each one stands
// for `sample` of them. Queries sum _sample_interval * double2.
export const exportDataPoint = (event: ExportEvent, build: string, sample: number): DataPoint => ({
  indexes: ["export"],
  blobs: [
    event.format,
    event.source,
    event.outcome,
    event.reason,
    event.delivery,
    event.style,
    event.frame,
    event.signedIn ? "yes" : "no",
    event.device,
    build,
  ],
  doubles: [event.seconds, sample],
});

export const animatedDataPoint = (result: AnimatedResult, build: string): DataPoint => ({
  indexes: ["animated"],
  blobs: [result, "", "", "", "", "", "", "", "", build],
  doubles: [0, 1],
});

export const loadDataPoint = (source: LoadSource, build: string, sample: number): DataPoint => ({
  indexes: ["load"],
  blobs: [source, "", "", "", "", "", "", "", "", build],
  doubles: [0, sample],
});

// STATS_SAMPLE: send 1 in N. Anything odd falls back to every event.
export const parseSample = (value: unknown) => {
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 && count <= 1000 ? count : 1;
};

// ANALYTICS: on unless set to "off".
export const isStatsOn = (value: unknown) => value !== "off";

// Export history helpers with no Worker bindings, so the tests can load them.

import { mastodonStatusFrom } from "../lib/mastodon.ts";
import { sanitizeSettings } from "./authCore.ts";

export const HISTORY_PAGE_SIZE = 30;
// Older entries past this many are trimmed as new ones arrive.
export const HISTORY_KEEP = 500;
// Caps one account's D1 writes, since Workers Free stops D1 for the day at
// 100,000 rows written across the whole site.
export const HISTORY_DAILY_CAP = 100;

const MAX_TITLE_LENGTH = 140;
const KINDS = new Set(["png", "gif", "mp4"]);

export type ExportPlatform = "x" | "reddit" | "hn" | "bsky" | "mastodon";
export type ExportKind = "png" | "gif" | "mp4";

export interface ExportEntry {
  platform: ExportPlatform;
  sourceUrl: string;
  title: string;
  kind: ExportKind;
  settings: string | null;
}

const X_STATUS = /^\/(\w{1,15}|i)\/status\/(\d{1,25})\/?$/;
const BSKY_POST = /^\/profile\/(did:(?:plc|web):[\w.:%-]{1,200}|[\w-]+(?:\.[\w-]+){1,10})\/post\/([\w.~-]{1,64})\/?$/;
const REDDIT_POST = /^\/r\/([\w-]{1,50})\/comments\/(\w{1,20})(?:\/[^/]*)?(?:\/(\w{1,20}))?\/?$/;
const MASTODON_POST = /^\/@([\w.-]{1,64}(?:@[\w.-]{1,253})?)\/[0-9A-Za-z]{1,40}$/;

// The post's link rebuilt from its parts, or null for anything that isn't a
// post on x.com, reddit.com, news.ycombinator.com or bsky.app.
export const canonicalSourceUrl = (input: unknown): { platform: ExportPlatform; url: string } | null => {
  if (typeof input !== "string" || input.length > 500) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") {
    return null;
  }
  if (url.hostname === "x.com") {
    const match = X_STATUS.exec(url.pathname);
    return match ? { platform: "x", url: `https://x.com/${match[1]}/status/${match[2]}` } : null;
  }
  if (url.hostname === "www.reddit.com" || url.hostname === "reddit.com") {
    const match = REDDIT_POST.exec(url.pathname);
    if (!match) {
      return null;
    }
    const [, subreddit, postId, commentId] = match;
    const comment = commentId ? `_/${commentId}/` : "";
    return { platform: "reddit", url: `https://www.reddit.com/r/${subreddit}/comments/${postId}/${comment}` };
  }
  if (url.hostname === "news.ycombinator.com" && url.pathname === "/item") {
    const id = url.searchParams.get("id") ?? "";
    return /^\d{1,10}$/.test(id) ? { platform: "hn", url: `https://news.ycombinator.com/item?id=${id}` } : null;
  }
  if (url.hostname === "bsky.app") {
    const match = BSKY_POST.exec(url.pathname);
    return match
      ? { platform: "bsky", url: `https://bsky.app/profile/${match[1].toLowerCase()}/post/${match[2]}` }
      : null;
  }
  // Mastodon posts can be on any server, as /@user/id on the one they were
  // loaded from.
  const mastodon = mastodonStatusFrom(url);
  const user = MASTODON_POST.exec(url.pathname)?.[1];
  if (mastodon && user) {
    return { platform: "mastodon", url: `https://${mastodon.host}/@${user}/${mastodon.id}` };
  }
  return null;
};

export const cleanTitle = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  const title = input.replace(/\s+/g, " ").trim();
  if (!title) {
    return null;
  }
  const chars = Array.from(title);
  return chars.length > MAX_TITLE_LENGTH
    ? `${chars.slice(0, MAX_TITLE_LENGTH - 1).join("").trimEnd()}…`
    : title;
};

// One export as the browser reported it, checked and trimmed, or null.
export const cleanExportEntry = (body: Record<string, unknown>): ExportEntry | null => {
  const source = canonicalSourceUrl(body.sourceUrl);
  const title = cleanTitle(body.title);
  if (!source || !title || typeof body.kind !== "string" || !KINDS.has(body.kind)) {
    return null;
  }
  const settings = sanitizeSettings(body.settings);
  return {
    platform: source.platform,
    sourceUrl: source.url,
    title,
    kind: body.kind as ExportKind,
    settings: settings && Object.keys(settings).length > 0 ? JSON.stringify(settings) : null,
  };
};

// Pages continue from the last entry shown: "<created_at>.<id>".
export const parseCursor = (input: string | null): { createdAt: number; id: string } | null => {
  const match = input ? /^(\d{1,15})\.([\w-]{1,64})$/.exec(input) : null;
  return match ? { createdAt: Number(match[1]), id: match[2] } : null;
};

export const cursorFor = (entry: { created_at: number; id: string }) => `${entry.created_at}.${entry.id}`;

// Midnight UTC, when the daily cap and D1's own daily limits start over.
export const startOfUtcDay = (now: number) => now - (now % (24 * 60 * 60 * 1000));

export interface ExportRow {
  id: string;
  created_at: number;
  platform: string;
  source_url: string;
  title: string;
  kind: string;
  settings: string | null;
  has_thumbnail: number;
}

export const toExport = (row: ExportRow) => ({
  id: row.id,
  createdAt: row.created_at,
  platform: row.platform,
  sourceUrl: row.source_url,
  title: row.title,
  kind: row.kind,
  settings: row.settings ? JSON.parse(row.settings) : null,
  hasThumbnail: row.has_thumbnail === 1,
});

// Thumbnails are small JPEGs the browser makes from the export, kept in R2
// only for accounts that turned them on.
export const THUMBNAIL_MAX_BYTES = 48 * 1024;
// A thumbnail can only be added this soon after its entry was recorded.
export const THUMBNAIL_WINDOW_MS = 10 * 60 * 1000;

export const thumbnailPrefix = (userId: string) => `thumbnails/${userId}/`;
export const thumbnailKey = (userId: string, exportId: string) =>
  `${thumbnailPrefix(userId)}${exportId}.jpg`;

// A baseline or progressive JPEG under the size cap.
export const isThumbnail = (bytes: Uint8Array) =>
  bytes.length > 3 &&
  bytes.length <= THUMBNAIL_MAX_BYTES &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff;

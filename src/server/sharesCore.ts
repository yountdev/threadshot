// Public share pages: limits and checks with no Worker bindings, so the tests
// can load them.

import type { Platform } from "../lib/platforms.ts";
import { DAY_MS } from "../lib/time.ts";
import { canonicalSourceUrl, cleanTitle } from "./historyCore.ts";

export const SHARE_DAYS = 30;
export const SHARE_TTL_MS = SHARE_DAYS * DAY_MS;
// New links per account per UTC day, deleted ones included.
export const SHARE_DAILY_CAP = 10;
// Links an account can have up at once.
export const SHARE_LIVE_MAX = 50;
// New links per UTC day across the whole site, for D1's daily write limit.
export const SHARE_SITE_DAILY_CAP = 2000;
// R2's free tier is 10 GB; thumbnails and preserved images need some of it.
export const SHARE_STORAGE_BUDGET = 8 * 1024 * 1024 * 1024;
// X refuses card images over 5 MB, so a bigger one wouldn't preview anyway.
export const SHARE_MAX_BYTES = 5 * 1024 * 1024;
export const SHARE_MIN_SIDE = 64;
export const SHARE_MAX_WIDTH = 4096;
export const SHARE_MAX_HEIGHT = 16384;
// The image must arrive this soon after the link was made.
export const SHARE_UPLOAD_WINDOW_MS = 10 * 60 * 1000;
export const ALT_TEXT_MAX = 1500;
// Open reports that hide a link until it's reviewed.
export const HOLD_AFTER_REPORTS = 3;
export const REPORT_DETAILS_MAX = 1000;
// Removal records and preserved images.
export const REMOVED_KEEP_MS = 365 * DAY_MS;
// Resolved reports, after the link is gone.
export const DELETED_KEEP_MS = SHARE_TTL_MS;

const SHARE_ID_LENGTH = 8;
const ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const SHARE_ID = new RegExp(`^[${ID_ALPHABET}]{${SHARE_ID_LENGTH}}$`);

// 32 letters and digits without 0/o or 1/l, so a link read aloud still
// works: 2^40 possible ids.
export const newShareId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(SHARE_ID_LENGTH));
  return [...bytes].map((byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join("");
};

export const isShareId = (input: unknown): input is string =>
  typeof input === "string" && SHARE_ID.test(input);

// A link holds up to this many images, for a post split into parts.
export const SHARE_MAX_PARTS = 20;

// The first image keeps the plain key, so older links still work.
export const shareKey = (id: string, part = 1) => (part > 1 ? `shares/${id}/${part}` : `shares/${id}`);
export const heldKey = (id: string, part = 1) => (part > 1 ? `held/${id}/${part}` : `held/${id}`);
export const preservedKey = (id: string, part = 1, prefix?: string | null) =>
  prefix ? `preserved/${id}/${prefix}/${part}` : part > 1 ? `preserved/${id}/${part}` : `preserved/${id}`;

export const partCount = (parts: unknown) =>
  typeof parts === "number" && Number.isInteger(parts) && parts >= 1 && parts <= SHARE_MAX_PARTS ? parts : 1;

export const shareKeys = (id: string, parts: unknown, key = shareKey) =>
  Array.from({ length: partCount(parts) }, (_, index) => key(id, index + 1));

const idFromPrefixedKey = (prefix: string, key: string) => {
  if (!key.startsWith(prefix)) {
    return null;
  }
  const match = /^([^/]+)(?:\/(\d+))?$/.exec(key.slice(prefix.length));
  if (!match || !isShareId(match[1])) {
    return null;
  }
  const part = match[2] === undefined ? 1 : Number(match[2]);
  return part >= 1 && part <= SHARE_MAX_PARTS ? match[1] : null;
};

export interface PreservedKeyInfo {
  id: string;
  prefix: string | null;
}

export const parsePreservedKey = (key: string): PreservedKeyInfo | null => {
  if (!key.startsWith("preserved/")) {
    return null;
  }
  const segments = key.slice("preserved/".length).split("/");
  if (segments.length === 1) {
    return isShareId(segments[0]) ? { id: segments[0], prefix: null } : null;
  }
  if (segments.length === 2) {
    if (!isShareId(segments[0]) || !/^\d+$/.test(segments[1])) {
      return null;
    }
    const part = Number(segments[1]);
    return part >= 1 && part <= SHARE_MAX_PARTS ? { id: segments[0], prefix: null } : null;
  }
  if (segments.length === 3) {
    if (!isShareId(segments[0]) || !/^[\w-]{1,64}$/.test(segments[1]) || !/^\d+$/.test(segments[2])) {
      return null;
    }
    const part = Number(segments[2]);
    return part >= 1 && part <= SHARE_MAX_PARTS ? { id: segments[0], prefix: segments[1] } : null;
  }
  return null;
};

// The link id behind an image's key in shares/, held/, or preserved/, or null.
export const shareIdFromKey = (key: string) => idFromPrefixedKey("shares/", key);
export const heldIdFromKey = (key: string) => idFromPrefixedKey("held/", key);
export const preservedIdFromKey = (key: string) => parsePreservedKey(key)?.id ?? null;

// Which image of a link a request asks for, from ?part=, or null.
export const partParam = (input: string | null, parts: number) => {
  if (input === null) {
    return 1;
  }
  const part = /^\d{1,2}$/.test(input) ? Number(input) : 0;
  return part >= 1 && part <= parts ? part : null;
};

export interface ShareEntry {
  platform: Platform;
  sourceUrl: string;
  title: string;
  altText: string;
  exportId: string | null;
  parts: number;
}

const cleanAltText = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const text = input.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!text) {
    return null;
  }
  const chars = Array.from(text);
  return chars.length > ALT_TEXT_MAX ? `${chars.slice(0, ALT_TEXT_MAX - 1).join("").trimEnd()}…` : text;
};

// What the editor sends when making a link, checked and trimmed, or null.
export const cleanShareEntry = (body: Record<string, unknown>): ShareEntry | null => {
  const source = canonicalSourceUrl(body.sourceUrl);
  const title = cleanTitle(body.title);
  const altText = cleanAltText(body.altText);
  if (!source || !title || !altText) {
    return null;
  }
  const exportId = typeof body.exportId === "string" && /^[\w-]{1,64}$/.test(body.exportId) ? body.exportId : null;
  if (body.parts !== undefined && partCount(body.parts) !== body.parts) {
    return null;
  }
  return { platform: source.platform, sourceUrl: source.url, title, altText, exportId, parts: partCount(body.parts) };
};

export interface ImageInfo {
  type: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

const readU32 = (bytes: Uint8Array, at: number) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const readU16 = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Start-of-frame markers; C4, C8 and CC are other things.
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export const pngInfo = (bytes: Uint8Array): ImageInfo | null => {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    return null;
  }
  // The first chunk must be IHDR.
  if (readU32(bytes, 8) !== 13 || String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR") {
    return null;
  }
  return { type: "image/png", width: readU32(bytes, 16), height: readU32(bytes, 20) };
};

const jpegInfo = (bytes: Uint8Array): ImageInfo | null => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let at = 2;
  // Only the headers before the first frame are walked, never the image data.
  for (let segments = 0; segments < 64 && at + 4 <= bytes.length; segments++) {
    if (bytes[at] !== 0xff) {
      return null;
    }
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }
    const length = readU16(bytes, at + 2);
    if (length < 2) {
      return null;
    }
    if (JPEG_SOF.has(marker)) {
      if (at + 9 > bytes.length) {
        return null;
      }
      return { type: "image/jpeg", height: readU16(bytes, at + 5), width: readU16(bytes, at + 7) };
    }
    at += 2 + length;
  }
  return null;
};

// The image's real type and size from its own header, or null for anything
// that isn't a PNG or JPEG of a size a thread could be.
export const imageInfo = (bytes: Uint8Array): ImageInfo | null => {
  if (bytes.length === 0 || bytes.length > SHARE_MAX_BYTES) {
    return null;
  }
  const info = pngInfo(bytes) ?? jpegInfo(bytes);
  if (
    !info ||
    info.width < SHARE_MIN_SIDE ||
    info.height < SHARE_MIN_SIDE ||
    info.width > SHARE_MAX_WIDTH ||
    info.height > SHARE_MAX_HEIGHT
  ) {
    return null;
  }
  return info;
};

export const REPORT_REASONS = {
  "child-safety": "Sexual content involving a child, or a child at risk",
  illegal: "Other illegal content",
  private: "Someone's private information",
  harassment: "Harassment, threats or hate",
  copyright: "Copyright or trademark",
  spam: "Spam, or not a screenshot of a post",
  other: "Something else",
} as const;

export type ReportReason = keyof typeof REPORT_REASONS;

export const isReportReason = (input: unknown): input is ReportReason =>
  typeof input === "string" && Object.hasOwn(REPORT_REASONS, input);

// A child-safety report hides the link at once; anything else waits for a
// few different people.
export const HOLD_AT_ONCE: ReportReason[] = ["child-safety"];
export const holdsAtOnce = (reason: ReportReason) => HOLD_AT_ONCE.includes(reason);

export const cleanReportDetails = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const text = input.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return text ? Array.from(text).slice(0, REPORT_DETAILS_MAX).join("") : null;
};

// What a visitor sees at /s/<id>.
export type ShareView =
  | { state: "live" }
  | { state: "held" }
  | { state: "expired" }
  | { state: "deleted" }
  | { state: "removed" }
  | { state: "missing" };

export const shareView = (row: { status: string; expires_at: number } | null, now: number): ShareView => {
  if (!row || row.status === "pending" || row.status === "uploading") {
    return { state: "missing" };
  }
  if (row.status === "removed") {
    return { state: "removed" };
  }
  if (row.status === "deleted") {
    return { state: "deleted" };
  }
  if (row.status === "expired" || row.expires_at <= now) {
    return { state: "expired" };
  }
  return row.status === "held" ? { state: "held" } : row.status === "live" ? { state: "live" } : { state: "missing" };
};

// Statuses that hold an image in shares/ and count toward the caps.
export const UP_STATUSES = "('pending', 'uploading', 'live', 'held')";
// Statuses of a link whose page is up.
export const LIVE_STATUSES = "('live', 'held')";

// How a link looks to its owner in history and on the account page.
export interface ShareRow {
  id: string;
  created_at: number;
  expires_at: number;
  status: string;
  title: string;
  source_url: string;
  platform: string;
}

export const toShare = (row: ShareRow) => ({
  id: row.id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  status: row.status === "held" ? "held" : "live",
  title: row.title,
  sourceUrl: row.source_url,
  platform: row.platform,
});

// A link with an open child-safety report stays put until it's reviewed:
// its owner, account deletion and expiry can't remove the image.
export const UNDER_CHILD_SAFETY_SQL = `EXISTS (SELECT 1 FROM share_reports
  WHERE share_reports.share_id = shares.id AND share_reports.resolved_at IS NULL
    AND share_reports.reason = 'child-safety')`;

// One account's counts, from its own rows: made today and up now.
export const USER_QUOTA_SQL = `SELECT
  (SELECT COUNT(*) FROM shares WHERE user_id = ?1 AND created_at >= ?2) AS today,
  (SELECT COUNT(*) FROM shares WHERE user_id = ?1 AND status IN ${UP_STATUSES} AND expires_at > ?3) AS up,
  EXISTS (SELECT 1 FROM share_blocks WHERE kind = 'user' AND value = ?1) AS blocked`;

// Site-wide counts computed from the full shares table; used to seed and
// nightly reconcile the single-row share_site_stats counter table.
export const SITE_STATS_SQL = `SELECT
  (SELECT COUNT(*) FROM shares WHERE created_at >= ?1) AS site_today,
  (SELECT COALESCE(SUM(COALESCE(bytes, ${SHARE_MAX_BYTES} * parts)), 0) FROM shares WHERE status IN ${UP_STATUSES})
    + (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE preserved = 1 AND status = 'removed') AS stored`;

export interface SiteStatsRow {
  day_start: number;
  site_today: number;
  stored_bytes: number;
}

export const READ_SITE_STATS_SQL = "SELECT day_start, site_today, stored_bytes FROM share_site_stats WHERE id = 1";

// The insert re-checks both the account's caps and the single-row site
// counters, so parallel requests can't pass them together.
export const INSERT_SHARE_SQL = `INSERT INTO shares
  (id, user_id, export_id, created_at, expires_at, status, platform, source_url, title, alt_text, parts)
  SELECT ?1, ?2, (SELECT id FROM exports WHERE id = ?3 AND user_id = ?2), ?4, ?5, 'pending', ?6, ?7, ?8, ?9, ?11
  WHERE (SELECT COUNT(*) FROM shares WHERE user_id = ?2 AND created_at >= ?10) < ${SHARE_DAILY_CAP}
    AND (SELECT COUNT(*) FROM shares WHERE user_id = ?2 AND status IN ${UP_STATUSES} AND expires_at > ?4) < ${SHARE_LIVE_MAX}
    AND NOT EXISTS (SELECT 1 FROM share_blocks WHERE kind = 'user' AND value = ?2)
    AND EXISTS (
      SELECT 1 FROM share_site_stats
      WHERE id = 1
        AND (CASE WHEN day_start < ?10 THEN 0 ELSE site_today END) < ${SHARE_SITE_DAILY_CAP}
        AND stored_bytes + ${SHARE_MAX_BYTES} * ?11 <= ${SHARE_STORAGE_BUDGET}
    )`;

// Paired in the same D1 batch right after INSERT_SHARE_SQL: increments
// site_today (resetting on UTC day rollover) and reserves worst-case bytes
// only when the share row was actually inserted.
export const RESERVE_SITE_STATS_SQL = `UPDATE share_site_stats
  SET
    site_today = CASE WHEN day_start < ?2 THEN 1 ELSE site_today + 1 END,
    day_start = MAX(day_start, ?2),
    stored_bytes = stored_bytes + ?3
  WHERE id = 1
    AND EXISTS (SELECT 1 FROM shares WHERE id = ?1)`;

// Paired in the same D1 batch right before shares leave UP_STATUSES: subtracts
// their tracked bytes (actual bytes once uploaded, or reserved bytes while
// pending/uploading), clamped at zero.
export const releaseShareBytesSql = (where: string) =>
  `UPDATE share_site_stats
   SET stored_bytes = MAX(0, stored_bytes - (
     SELECT COALESCE(SUM(COALESCE(bytes, ${SHARE_MAX_BYTES} * parts)), 0)
     FROM shares WHERE ${where} AND status IN ${UP_STATUSES} AND NOT ${UNDER_CHILD_SAFETY_SQL}
   ))
   WHERE id = 1`;

// Recomputes share_site_stats from SITE_STATS_SQL during nightly cleanup so
// any unexpected counter drift self-corrects.
export const RECONCILE_SITE_STATS_SQL = `INSERT INTO share_site_stats (id, day_start, site_today, stored_bytes)
  SELECT 1, ?1, site_today, stored FROM (${SITE_STATS_SQL})
  WHERE 1 = 1
  ON CONFLICT(id) DO UPDATE SET
    day_start = excluded.day_start,
    site_today = excluded.site_today,
    stored_bytes = excluded.stored_bytes`;

export interface ShareQuota {
  today: number;
  up: number;
  blocked: number;
  site_today: number;
  stored: number;
}

// Why a new link is refused, or null when it may be made.
export const quotaRefusal = (quota: ShareQuota, parts = 1): { status: number; error: string } | null => {
  if (quota.blocked) {
    return { status: 403, error: "This account can't make public links." };
  }
  if (quota.today >= SHARE_DAILY_CAP) {
    return { status: 429, error: `You can make ${SHARE_DAILY_CAP} links a day. Try again tomorrow.` };
  }
  if (quota.up >= SHARE_LIVE_MAX) {
    return { status: 409, error: `You can have ${SHARE_LIVE_MAX} links up at once. Delete one first.` };
  }
  if (quota.site_today >= SHARE_SITE_DAILY_CAP || quota.stored + SHARE_MAX_BYTES * partCount(parts) > SHARE_STORAGE_BUDGET) {
    return { status: 503, error: "Links are full for today. Download the image instead." };
  }
  return null;
};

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

// The key that makes repeat exports of a post one entry. X posts go by their
// status id, since the handle in the link can differ for the same post.
export const postKey = (platform: ExportPlatform, sourceUrl: string) => {
  const status = platform === "x" ? /\/status\/(\d+)$/.exec(sourceUrl) : null;
  return status ? `x:${status[1]}` : sourceUrl;
};

// Records an export, or folds it into the post's entry when there is one:
// that entry moves to the top with the new format added to its list, and
// keeps its pin, tags, public link and thumbnail. Binds: ?1 id, ?2 user id,
// ?3 time, ?4 platform, ?5 link, ?6 post key, ?7 title, ?8 kind, ?9 settings,
// ?10 the day (historyEditDay) and ?11 the daily cap. COUNT_SAVE_SQL runs
// first in the same batch.
export const RECORD_EXPORT_SQL = `INSERT INTO exports
    (id, user_id, created_at, platform, source_url, post_key, title, kind, kinds, settings)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9
  WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2 AND history_enabled = 1
    AND history_saves_day = ?10 AND history_saves <= ?11)
  ON CONFLICT (user_id, post_key) DO UPDATE SET
    created_at = excluded.created_at,
    kind = excluded.kind,
    kinds = CASE
      WHEN instr(',' || COALESCE(exports.kinds, exports.kind) || ',', ',' || excluded.kind || ',') > 0
        THEN COALESCE(exports.kinds, exports.kind)
      ELSE COALESCE(exports.kinds, exports.kind) || ',' || excluded.kind
    END,
    settings = excluded.settings
  RETURNING id, has_thumbnail`;

// Counts every recorded export, merged ones too, since each is a D1 write.
// Binds: ?1 the day (historyEditDay), ?2 user id, ?3 the daily cap. It stops
// one past the cap, so refused saves can't grow it.
export const COUNT_SAVE_SQL = `UPDATE users SET
  history_saves = CASE WHEN history_saves_day = ?1 THEN MIN(history_saves + 1, ?3 + 1) ELSE 1 END,
  history_saves_day = ?1
  WHERE id = ?2 AND history_enabled = 1`;

const KIND_ORDER: ExportKind[] = ["png", "gif", "mp4"];

// Every format made from the post, in a fixed order.
export const parseKinds = (kinds: string | null | undefined, kind: string): ExportKind[] => {
  const made = new Set((kinds ?? kind).split(","));
  made.add(kind);
  return KIND_ORDER.filter((item) => made.has(item));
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
  kinds?: string | null;
  settings: string | null;
  has_thumbnail: number;
  pinned_at: number | null;
  tags: string | null;
  share?: string | null;
}

// The columns toExport reads, with the entry's tag names as a JSON array.
export const EXPORT_COLUMNS = `exports.id, exports.created_at, exports.platform, exports.source_url,
  exports.title, exports.kind, exports.kinds, exports.settings, exports.has_thumbnail, exports.pinned_at,
  (SELECT json_group_array(name) FROM (
     SELECT tags.name FROM export_tags JOIN tags ON tags.id = export_tags.tag_id
     WHERE export_tags.export_id = exports.id ORDER BY tags.name)) AS tags,
  (SELECT json_object('id', shares.id, 'expiresAt', shares.expires_at, 'status', shares.status)
     FROM shares WHERE shares.export_id = exports.id AND shares.status IN ('live', 'held')
     ORDER BY shares.created_at DESC LIMIT 1) AS share`;

const parseTags = (input: string | null): string[] => {
  try {
    const parsed = input ? JSON.parse(input) : [];
    return Array.isArray(parsed) ? parsed.filter((tag) => typeof tag === "string") : [];
  } catch {
    return [];
  }
};

// The entry's public link while it's up, as /s/<id>.
const parseShare = (input: string | null): { id: string; expiresAt: number; held: boolean } | null => {
  try {
    const parsed = input ? (JSON.parse(input) as { id?: unknown; expiresAt?: unknown; status?: unknown }) : null;
    return parsed && typeof parsed.id === "string" && typeof parsed.expiresAt === "number"
      ? { id: parsed.id, expiresAt: parsed.expiresAt, held: parsed.status === "held" }
      : null;
  } catch {
    return null;
  }
};

export const toExport = (row: ExportRow) => ({
  id: row.id,
  createdAt: row.created_at,
  platform: row.platform,
  sourceUrl: row.source_url,
  title: row.title,
  kind: row.kind,
  kinds: parseKinds(row.kinds, row.kind),
  settings: row.settings ? JSON.parse(row.settings) : null,
  hasThumbnail: row.has_thumbnail === 1,
  pinnedAt: row.pinned_at ?? null,
  tags: parseTags(row.tags),
  share: parseShare(row.share ?? null),
});

// Pinned entries skip the HISTORY_KEEP trim, so they have a cap of their own.
export const HISTORY_PINS_MAX = 50;
export const TAGS_MAX = 30;
export const TAGS_PER_ENTRY = 5;
export const TAG_NAME_MAX = 24;
// Pin and tag changes per account per UTC day, for D1's daily write limit.
export const HISTORY_DAILY_EDITS = 200;

export const cleanTagName = (input: unknown) => {
  if (typeof input !== "string") {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const name = input.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().replace(/^#+/, "");
  return name && Array.from(name).length <= TAG_NAME_MAX ? name : null;
};

// An entry's whole tag list, without repeats (ignoring case), or null when
// any name is unusable or there are too many.
export const cleanTagList = (input: unknown): string[] | null => {
  if (!Array.isArray(input) || input.length > TAGS_PER_ENTRY * 2) {
    return null;
  }
  const names = new Map<string, string>();
  for (const item of input) {
    const name = cleanTagName(item);
    if (!name) {
      return null;
    }
    if (!names.has(name.toLowerCase())) {
      names.set(name.toLowerCase(), name);
    }
  }
  return names.size <= TAGS_PER_ENTRY ? [...names.values()] : null;
};

export const historyEditDay = (now: number) => Math.floor(startOfUtcDay(now) / 86_400_000);

// Counts one change and returns the new count. It stops one past the cap, so
// a run of refused changes can't grow it.
export const countEditSql = `UPDATE users SET
  history_edits = CASE WHEN history_edits_day = ?1 THEN MIN(history_edits + 1, ${HISTORY_DAILY_EDITS + 1}) ELSE 1 END,
  history_edits_day = ?1
  WHERE id = ?2 RETURNING history_edits`;

// True while the account is within today's changes, after countEditSql ran.
export const withinEditsSql = `(SELECT history_edits FROM users WHERE id = ?) <= ${HISTORY_DAILY_EDITS}`;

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

const MAX_SEARCH_TERMS = 8;

// The words of a history search, lowercased, with "@" and "r/" dropped so
// "@jack" and "r/pics" find the handle and subreddit.
export const searchTerms = (input: unknown): string[] => {
  if (typeof input !== "string") {
    return [];
  }
  const words = input
    .slice(0, 200)
    .toLowerCase()
    .replace(/(^|\s)r\//g, "$1")
    .match(/[\p{L}\p{N}]+/gu);
  return [...new Set(words ?? [])].slice(0, MAX_SEARCH_TERMS);
};

// An FTS5 query that matches every term as a word prefix, within one account.
// Terms are only letters and digits, so quoting them is enough.
export const searchMatch = (terms: string[], ownerHex: string) =>
  `owner : "${ownerHex}" AND {title source} : (${terms.map((term) => `"${term}"*`).join(" AND ")})`;

// What SQLite's hex() gives for the user id, so the owner column matches.
export const ownerHex = (userId: string) =>
  [...new TextEncoder().encode(userId)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();

export interface HistoryFilter {
  userId: string;
  tag: string | null;
  terms: string[];
}

// One account's entries that have the tag and match every search term:
// either all pinned ones, by pin time, or a page of the rest after the cursor.
export const historyListQuery = (
  filter: HistoryFilter,
  part: { pinned: true } | { pinned: false; cursor: { createdAt: number; id: string } | null; limit: number }
): { sql: string; binds: (string | number)[] } => {
  const where = ["exports.user_id = ?"];
  const binds: (string | number)[] = [filter.userId];
  if (filter.tag) {
    where.push(`EXISTS (SELECT 1 FROM export_tags JOIN tags ON tags.id = export_tags.tag_id
      WHERE export_tags.export_id = exports.id AND tags.name = ?)`);
    binds.push(filter.tag);
  }
  if (filter.terms.length > 0) {
    where.push("exports.rowid IN (SELECT rowid FROM exports_search WHERE exports_search MATCH ?)");
    binds.push(searchMatch(filter.terms, ownerHex(filter.userId)));
  }
  if (part.pinned) {
    where.push("exports.pinned_at IS NOT NULL");
    return {
      sql: `SELECT ${EXPORT_COLUMNS} FROM exports WHERE ${where.join(" AND ")} ORDER BY exports.pinned_at DESC, exports.id DESC`,
      binds,
    };
  }
  const createdAt = part.cursor?.createdAt ?? Number.MAX_SAFE_INTEGER;
  where.push(
    "exports.pinned_at IS NULL",
    "(exports.created_at < ? OR (exports.created_at = ? AND exports.id < ?))"
  );
  binds.push(createdAt, createdAt, part.cursor?.id ?? "", part.limit);
  return {
    sql: `SELECT ${EXPORT_COLUMNS} FROM exports WHERE ${where.join(" AND ")}
      ORDER BY exports.created_at DESC, exports.id DESC LIMIT ?`,
    binds,
  };
};

// Deletes an account's unpinned entries past the newest HISTORY_KEEP. The
// search index follows through its delete trigger.
export const TRIM_EXPORTS_SQL = `DELETE FROM exports WHERE id IN (
    SELECT id FROM exports WHERE user_id = ? AND pinned_at IS NULL
    ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)
  RETURNING id, has_thumbnail`;

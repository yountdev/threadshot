import type { APIRoute } from "astro";

import { utcDay } from "../../../../lib/time";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import {
  cleanExportEntry,
  cleanTagName,
  COUNT_SAVE_SQL,
  cursorFor,
  type ExportRow,
  HISTORY_DAILY_CAP,
  HISTORY_KEEP,
  HISTORY_PAGE_SIZE,
  historyListQuery,
  parseCursor,
  postKey,
  RECORD_EXPORT_SQL,
  searchTerms,
  toExport,
  TRIM_EXPORTS_SQL,
} from "../../../../server/historyCore";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql } from "../../../../server/shares";
import { deleteAllThumbnails, deleteThumbnails, thumbnailStore } from "../../../../server/thumbnails";

// History, newest first, a page at a time. Pinned entries come apart from
// the pages, with the first one, along with the tags in use. "tag" and "q"
// (every word of the title, handle, subreddit or site) narrow both.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const params = context.url.searchParams;
  const cursor = parseCursor(params.get("before"));
  const tag = params.has("tag") ? cleanTagName(params.get("tag")) : null;
  if (params.has("tag") && !tag) {
    return fail(400, "That tag can't be found.");
  }
  const filter = { userId: auth.userId, tag, terms: searchTerms(params.get("q")) };
  const db = auth.db;
  const prepare = ({ sql, binds }: { sql: string; binds: (string | number)[] }) => db.prepare(sql).bind(...binds);
  try {
    const page = prepare(historyListQuery(filter, { pinned: false, cursor, limit: HISTORY_PAGE_SIZE + 1 }));
    const first = cursor
      ? []
      : [
          prepare(historyListQuery(filter, { pinned: true })),
          db
            .prepare(
              `SELECT tags.name, COUNT(*) AS count FROM tags JOIN export_tags ON export_tags.tag_id = tags.id
               WHERE tags.user_id = ? GROUP BY tags.id ORDER BY tags.name`
            )
            .bind(auth.userId),
        ];
    const [{ results }, pinned, tags] = await db.batch([page, ...first]);
    const rows = results as ExportRow[];
    const entries = rows.slice(0, HISTORY_PAGE_SIZE);
    const last = entries.at(-1);
    return json({
      exports: entries.map(toExport),
      next: rows.length > HISTORY_PAGE_SIZE && last ? cursorFor(last) : null,
      ...(pinned && tags
        ? {
            pinned: (pinned.results as ExportRow[]).map(toExport),
            tags: tags.results as { name: string; count: number }[],
          }
        : {}),
    });
  } catch {
    return unavailable();
  }
};

// Records one finished export. Skipped, not refused, when history is off or
// the account has reached today's cap, so the editor never shows an error.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("HISTORY_LIMIT", context, auth.userId)) > 0) {
    return fail(429, "Too many exports at once. Try again in a minute.");
  }
  const entry = cleanExportEntry(await readJson(context.request));
  if (!entry) {
    return fail(400, "That export can't be saved.");
  }
  const now = nowMs();
  const id = randomToken(12);
  const day = utcDay(now);
  const count = auth.db.prepare(COUNT_SAVE_SQL).bind(day, auth.userId, HISTORY_DAILY_CAP);
  const insert = auth.db
    .prepare(RECORD_EXPORT_SQL)
    .bind(
      id,
      auth.userId,
      now,
      entry.platform,
      entry.sourceUrl,
      postKey(entry.platform, entry.sourceUrl),
      entry.title,
      entry.kind,
      entry.settings,
      day,
      HISTORY_DAILY_CAP
    );
  const thumbnails = auth.db
    .prepare("SELECT thumbnails_enabled FROM users WHERE id = ?")
    .bind(auth.userId);
  // Trimming reads up to HISTORY_KEEP rows, so it runs on about one save in
  // ten. Pinned entries are never trimmed.
  const trim = auth.db.prepare(TRIM_EXPORTS_SQL).bind(auth.userId, HISTORY_KEEP);
  try {
    const [, result, user, trimmed] = await auth.db.batch(
      Math.random() < 0.1 ? [count, insert, thumbnails, trim] : [count, insert, thumbnails]
    );
    // A repeat export of a post comes back with that post's entry.
    const saved = result.results[0] as { id: string; has_thumbnail: number } | undefined;
    if (trimmed) {
      const gone = (trimmed.results as { id: string; has_thumbnail: number }[])
        .filter((row) => row.has_thumbnail === 1)
        .map((row) => row.id);
      context.locals.cfContext.waitUntil(deleteThumbnails(auth.userId, gone).catch(() => undefined));
    }
    const wantsThumbnail =
      (user.results[0] as { thumbnails_enabled: number } | undefined)?.thumbnails_enabled === 1;
    return json({
      recorded: saved !== undefined,
      id: saved?.id ?? null,
      thumbnail: saved?.has_thumbnail === 0 && wantsThumbnail && thumbnailStore() !== null,
    });
  } catch {
    return unavailable();
  }
};

// Clears the whole history, thumbnails included.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    // Rows first, so a thumbnail upload in flight sees its row gone. Links
    // made from history entries go too.
    const [shares] = await auth.db.batch([
      auth.db.prepare(deleteSharesSql("user_id = ? AND export_id IS NOT NULL")).bind(auth.userId),
      auth.db.prepare("DELETE FROM exports WHERE user_id = ?").bind(auth.userId),
      auth.db.prepare("DELETE FROM tags WHERE user_id = ?").bind(auth.userId),
    ]);
    const shareIds = (shares.results as { id: string }[]).map((share) => share.id);
    context.locals.cfContext.waitUntil(
      Promise.all([deleteAllThumbnails(auth.userId), deleteShareImages(shareIds)]).catch(() => undefined)
    );
    return json({ cleared: true });
  } catch {
    return unavailable();
  }
};

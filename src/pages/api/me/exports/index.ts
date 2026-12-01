import type { APIRoute } from "astro";

import { fail, json, nowMs, readJson, requireUser, unavailable } from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import {
  cleanExportEntry,
  cleanTagName,
  cursorFor,
  EXPORT_COLUMNS,
  type ExportRow,
  HISTORY_DAILY_CAP,
  HISTORY_KEEP,
  HISTORY_PAGE_SIZE,
  parseCursor,
  startOfUtcDay,
  toExport,
} from "../../../../server/historyCore";
import { deleteAllThumbnails, deleteThumbnails, thumbnailStore } from "../../../../server/thumbnails";

// History, newest first, a page at a time. Pinned entries come apart from
// the pages, with the first one, along with the tags in use.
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
  const tagFilter = `(?1 IS NULL OR EXISTS (
    SELECT 1 FROM export_tags JOIN tags ON tags.id = export_tags.tag_id
    WHERE export_tags.export_id = exports.id AND tags.name = ?1))`;
  const db = auth.db;
  try {
    const page = db
      .prepare(
        `SELECT ${EXPORT_COLUMNS} FROM exports
         WHERE user_id = ?2 AND pinned_at IS NULL AND ${tagFilter}
           AND (created_at < ?3 OR (created_at = ?3 AND id < ?4))
         ORDER BY created_at DESC, id DESC LIMIT ?5`
      )
      .bind(
        tag,
        auth.userId,
        cursor?.createdAt ?? Number.MAX_SAFE_INTEGER,
        cursor?.id ?? "",
        HISTORY_PAGE_SIZE + 1
      );
    const first = cursor
      ? []
      : [
          db
            .prepare(
              `SELECT ${EXPORT_COLUMNS} FROM exports
               WHERE user_id = ?2 AND pinned_at IS NOT NULL AND ${tagFilter}
               ORDER BY pinned_at DESC, id DESC`
            )
            .bind(tag, auth.userId),
          db
            .prepare(
              `SELECT tags.name, COUNT(*) AS count FROM tags JOIN export_tags ON export_tags.tag_id = tags.id
               WHERE tags.user_id = ? GROUP BY tags.id ORDER BY tags.name`
            )
            .bind(auth.userId),
        ];
    const [{ results }, pinned, tags] = await db.batch([page, ...first]);
    const rows = results as unknown as ExportRow[];
    const entries = rows.slice(0, HISTORY_PAGE_SIZE);
    const last = entries.at(-1);
    return json({
      exports: entries.map(toExport),
      next: rows.length > HISTORY_PAGE_SIZE && last ? cursorFor(last) : null,
      ...(pinned && tags
        ? {
            pinned: (pinned.results as unknown as ExportRow[]).map(toExport),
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
  const insert = auth.db
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind, settings)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND history_enabled = 1)
         AND (SELECT COUNT(*) FROM exports WHERE user_id = ? AND created_at >= ?) < ?`
    )
    .bind(
      id,
      auth.userId,
      now,
      entry.platform,
      entry.sourceUrl,
      entry.title,
      entry.kind,
      entry.settings,
      auth.userId,
      auth.userId,
      startOfUtcDay(now),
      HISTORY_DAILY_CAP
    );
  const thumbnails = auth.db
    .prepare("SELECT thumbnails_enabled FROM users WHERE id = ?")
    .bind(auth.userId);
  // Trimming reads up to HISTORY_KEEP rows, so it runs on about one save in
  // ten. Pinned entries are never trimmed.
  const trim = auth.db
    .prepare(
      `DELETE FROM exports WHERE id IN (
         SELECT id FROM exports WHERE user_id = ? AND pinned_at IS NULL
         ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)
       RETURNING id, has_thumbnail`
    )
    .bind(auth.userId, HISTORY_KEEP);
  try {
    const [result, user, trimmed] = await auth.db.batch(
      Math.random() < 0.1 ? [insert, thumbnails, trim] : [insert, thumbnails]
    );
    const recorded = result.meta.changes > 0;
    if (trimmed) {
      const gone = (trimmed.results as { id: string; has_thumbnail: number }[])
        .filter((row) => row.has_thumbnail === 1)
        .map((row) => row.id);
      context.locals.cfContext.waitUntil(deleteThumbnails(auth.userId, gone).catch(() => undefined));
    }
    const wantsThumbnail =
      (user.results[0] as { thumbnails_enabled: number } | undefined)?.thumbnails_enabled === 1;
    return json({
      recorded,
      id: recorded ? id : null,
      thumbnail: recorded && wantsThumbnail && thumbnailStore() !== null,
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
    // Rows first, so a thumbnail upload in flight sees its row gone.
    await auth.db.batch([
      auth.db.prepare("DELETE FROM exports WHERE user_id = ?").bind(auth.userId),
      auth.db.prepare("DELETE FROM tags WHERE user_id = ?").bind(auth.userId),
    ]);
    context.locals.cfContext.waitUntil(deleteAllThumbnails(auth.userId).catch(() => undefined));
    return json({ cleared: true });
  } catch {
    return unavailable();
  }
};

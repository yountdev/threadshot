import type { APIRoute } from "astro";

import { fail, json, nowMs, readJson, requireUser, unavailable } from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import {
  cleanExportEntry,
  cursorFor,
  type ExportRow,
  HISTORY_DAILY_CAP,
  HISTORY_KEEP,
  HISTORY_PAGE_SIZE,
  parseCursor,
  startOfUtcDay,
  toExport,
} from "../../../../server/historyCore";
import { deleteAllThumbnails, deleteThumbnails, thumbnailStore } from "../../../../server/thumbnails";

// History, newest first, a page at a time.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const cursor = parseCursor(context.url.searchParams.get("before"));
  try {
    const { results } = await auth.db
      .prepare(
        `SELECT id, created_at, platform, source_url, title, kind, settings, has_thumbnail FROM exports
         WHERE user_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
         ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .bind(
        auth.userId,
        cursor?.createdAt ?? Number.MAX_SAFE_INTEGER,
        cursor?.createdAt ?? Number.MAX_SAFE_INTEGER,
        cursor?.id ?? "",
        HISTORY_PAGE_SIZE + 1
      )
      .all<ExportRow>();
    const page = results.slice(0, HISTORY_PAGE_SIZE);
    const last = page.at(-1);
    return json({
      exports: page.map(toExport),
      next: results.length > HISTORY_PAGE_SIZE && last ? cursorFor(last) : null,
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
  // Trimming reads up to HISTORY_KEEP rows, so it runs on about one save in ten.
  const trim = auth.db
    .prepare(
      `DELETE FROM exports WHERE id IN (
         SELECT id FROM exports WHERE user_id = ?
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
    await auth.db.prepare("DELETE FROM exports WHERE user_id = ?").bind(auth.userId).run();
    context.locals.cfContext.waitUntil(deleteAllThumbnails(auth.userId).catch(() => undefined));
    return json({ cleared: true });
  } catch {
    return unavailable();
  }
};

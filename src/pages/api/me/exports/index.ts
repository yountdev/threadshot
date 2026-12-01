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
        `SELECT id, created_at, platform, source_url, title, kind, settings FROM exports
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
  const insert = auth.db
    .prepare(
      `INSERT INTO exports (id, user_id, created_at, platform, source_url, title, kind, settings)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND history_enabled = 1)
         AND (SELECT COUNT(*) FROM exports WHERE user_id = ? AND created_at >= ?) < ?`
    )
    .bind(
      randomToken(12),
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
  // Trimming reads up to HISTORY_KEEP rows, so it runs on about one save in ten.
  const trim = auth.db
    .prepare(
      `DELETE FROM exports WHERE id IN (
         SELECT id FROM exports WHERE user_id = ?
         ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)`
    )
    .bind(auth.userId, HISTORY_KEEP);
  try {
    const [result] = await auth.db.batch(Math.random() < 0.1 ? [insert, trim] : [insert]);
    return json({ recorded: result.meta.changes > 0 });
  } catch {
    return unavailable();
  }
};

// Clears the whole history.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    await auth.db.prepare("DELETE FROM exports WHERE user_id = ?").bind(auth.userId).run();
    return json({ cleared: true });
  } catch {
    return unavailable();
  }
};

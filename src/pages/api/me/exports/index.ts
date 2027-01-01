import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { recordExport } from "../../../../server/history";
import {
  cleanExportEntry,
  cleanTagName,
  cursorFor,
  type ExportRow,
  HISTORY_PAGE_SIZE,
  historyListQuery,
  parseCursor,
  searchTerms,
  toExport,
} from "../../../../server/historyCore";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages } from "../../../../server/shares";
import { releaseShareBytesSql } from "../../../../server/sharesCore";
import { deleteAllThumbnails } from "../../../../server/thumbnails";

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
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const entry = cleanExportEntry(body);
  if (!entry) {
    return fail(400, "That export can't be saved.");
  }
  try {
    return json(await recordExport(auth.db, auth.userId, entry, (promise) => context.locals.cfContext.waitUntil(promise)));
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
  if ((await limitVisitor("HISTORY_LIMIT", context, `history-clear:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    // Rows first, so a thumbnail upload in flight sees its row gone. Links
    // made from history entries go too.
    const [, shares, deletedExports] = await auth.db.batch([
      auth.db.prepare(releaseShareBytesSql("user_id = ? AND export_id IS NOT NULL")).bind(auth.userId),
      auth.db.prepare(deleteSharesSql("user_id = ? AND export_id IS NOT NULL")).bind(auth.userId),
      auth.db.prepare("DELETE FROM exports WHERE user_id = ? RETURNING has_thumbnail").bind(auth.userId),
      auth.db.prepare("DELETE FROM tags WHERE user_id = ?").bind(auth.userId),
    ]);
    const shareIds = shares.results as ShareImages[];
    const hasThumbnails = (deletedExports.results as { has_thumbnail: number }[]).some(
      (row) => row.has_thumbnail === 1
    );
    const cleanups: Promise<unknown>[] = [];
    if (hasThumbnails) {
      cleanups.push(deleteAllThumbnails(auth.userId));
    }
    if (shareIds.length > 0) {
      cleanups.push(deleteShareImages(shareIds));
    }
    if (cleanups.length > 0) {
      context.locals.cfContext.waitUntil(Promise.all(cleanups).catch(() => undefined));
    }
    return json({ cleared: true });
  } catch {
    return unavailable();
  }
};

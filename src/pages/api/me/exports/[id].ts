import type { APIRoute } from "astro";

import { utcDay } from "../../../../lib/time";
import { nowMs, requireUser, unavailable } from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import {
  cleanTagList,
  countEditSql,
  EXPORT_COLUMNS,
  type ExportRow,
  HISTORY_DAILY_EDITS,
  HISTORY_PINS_MAX,
  TAGS_MAX,
  toExport,
  withinEditsSql,
} from "../../../../server/historyCore";
import { fail, json, readJson } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages } from "../../../../server/shares";
import { releaseShareBytesSql } from "../../../../server/sharesCore";
import { deleteThumbnails } from "../../../../server/thumbnails";

// Pins or unpins an entry, or replaces its tags.
export const PATCH: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("HISTORY_LIMIT", context, `history-edit:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const id = context.params.id ?? "";
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const pinned = typeof body.pinned === "boolean" ? body.pinned : undefined;
  const tags = "tags" in body ? cleanTagList(body.tags) : undefined;
  if (tags === null) {
    return fail(400, "Tags can be up to 24 characters, with at most 5 on an entry.");
  }
  if (pinned === undefined && tags === undefined) {
    return fail(400, "Nothing to change.");
  }
  const db = auth.db;
  try {
    const [entry, pins, existing] = await db.batch([
      db.prepare("SELECT pinned_at FROM exports WHERE id = ? AND user_id = ?").bind(id, auth.userId),
      db.prepare("SELECT COUNT(*) AS count FROM exports WHERE user_id = ? AND pinned_at IS NOT NULL").bind(auth.userId),
      db
        .prepare(
          `SELECT name, EXISTS (SELECT 1 FROM export_tags WHERE tag_id = tags.id) AS used
           FROM tags WHERE user_id = ?`
        )
        .bind(auth.userId),
    ]);
    const row = entry.results[0] as { pinned_at: number | null } | undefined;
    if (!row) {
      return fail(404, "That entry isn't in your history.");
    }
    if (pinned && row.pinned_at === null && (pins.results[0] as { count: number }).count >= HISTORY_PINS_MAX) {
      return fail(409, `You can pin up to ${HISTORY_PINS_MAX} entries. Unpin one first.`);
    }
    const tagRows = existing.results as { name: string; used: number }[];
    const known = new Set(tagRows.map((tag) => tag.name.toLowerCase()));
    const added = (tags ?? []).filter((name) => !known.has(name.toLowerCase()));
    if (added.length > 0 && tagRows.filter((tag) => tag.used === 1).length + added.length > TAGS_MAX) {
      return fail(409, `You can have up to ${TAGS_MAX} tags. Remove one from your entries first.`);
    }

    const now = nowMs();
    const owned = "EXISTS (SELECT 1 FROM exports WHERE id = ? AND user_id = ?)";
    const statements = [db.prepare(countEditSql).bind(utcDay(now), auth.userId)];
    if (pinned !== undefined) {
      if (pinned) {
        statements.push(
          db
            .prepare(
              `UPDATE exports SET pinned_at = COALESCE(pinned_at, ?)
               WHERE id = ? AND user_id = ? AND ${withinEditsSql}
                 AND (pinned_at IS NOT NULL OR (SELECT COUNT(*) FROM exports WHERE user_id = ? AND pinned_at IS NOT NULL) < ?)`
            )
            .bind(now, id, auth.userId, auth.userId, auth.userId, HISTORY_PINS_MAX)
        );
      } else {
        statements.push(
          db
            .prepare(
              `UPDATE exports SET pinned_at = NULL
               WHERE id = ? AND user_id = ? AND ${withinEditsSql}`
            )
            .bind(id, auth.userId, auth.userId)
        );
      }
    }
    if (tags !== undefined) {
      for (const name of added) {
        statements.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO tags (id, user_id, name, created_at)
               SELECT ?, ?, ?, ? WHERE ${withinEditsSql}
                 AND (SELECT COUNT(*) FROM tags WHERE user_id = ?) < ?`
            )
            .bind(randomToken(12), auth.userId, name, now, auth.userId, auth.userId, TAGS_MAX)
        );
      }
      statements.push(
        db
          .prepare(
            `DELETE FROM export_tags WHERE export_id = ? AND ${owned} AND ${withinEditsSql}
               AND tag_id NOT IN (SELECT id FROM tags WHERE user_id = ? AND name IN (SELECT value FROM json_each(?)))`
          )
          .bind(id, id, auth.userId, auth.userId, auth.userId, JSON.stringify(tags))
      );
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO export_tags (export_id, tag_id)
             SELECT ?, id FROM tags WHERE user_id = ? AND name IN (SELECT value FROM json_each(?))
               AND ${owned} AND ${withinEditsSql}`
          )
          .bind(id, auth.userId, JSON.stringify(tags), id, auth.userId, auth.userId)
      );
      statements.push(
        db
          .prepare("DELETE FROM tags WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM export_tags WHERE tag_id = tags.id)")
          .bind(auth.userId)
      );
    }
    statements.push(db.prepare(`SELECT ${EXPORT_COLUMNS} FROM exports WHERE id = ? AND user_id = ?`).bind(id, auth.userId));
    const results = await db.batch(statements);
    const edits = (results[0].results[0] as { history_edits: number } | undefined)?.history_edits ?? 0;
    const updated = results.at(-1)?.results[0] as ExportRow | undefined;
    if (!updated) {
      return fail(404, "That entry isn't in your history.");
    }
    if (edits > HISTORY_DAILY_EDITS) {
      return fail(429, "That's a lot of changes for one day. Try again tomorrow.");
    }
    return json({ entry: toExport(updated) });
  } catch {
    return unavailable();
  }
};

export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  if (!id) {
    return fail(404, "That entry isn't in your history.");
  }
  try {
    // The entry's public link goes with it.
    const [, shares, deleted] = await auth.db.batch([
      auth.db
        .prepare(releaseShareBytesSql("export_id = ? AND user_id = ?"))
        .bind(id, auth.userId),
      auth.db
        .prepare(deleteSharesSql("export_id = ? AND user_id = ?"))
        .bind(id, auth.userId),
      auth.db
        .prepare("DELETE FROM exports WHERE id = ? AND user_id = ? RETURNING has_thumbnail")
        .bind(id, auth.userId),
    ]);
    const row = deleted.results[0] as { has_thumbnail: number } | undefined;
    const shareIds = shares.results as ShareImages[];
    if (shareIds.length > 0) {
      context.locals.cfContext.waitUntil(deleteShareImages(shareIds).catch(() => undefined));
    }
    if (!row) {
      return fail(404, "That entry isn't in your history.");
    }
    if (row.has_thumbnail === 1) {
      context.locals.cfContext.waitUntil(deleteThumbnails(auth.userId, [id]).catch(() => undefined));
    }
    return json({ deleted: true });
  } catch {
    return unavailable();
  }
};

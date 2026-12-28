import { utcDay } from "../lib/time.ts";
import { nowMs } from "./accounts.ts";
import { randomToken } from "./authCore.ts";
import {
  COUNT_SAVE_SQL,
  type ExportEntry,
  HISTORY_DAILY_CAP,
  HISTORY_KEEP,
  postKey,
  RECORD_EXPORT_SQL,
  THUMBNAIL_WINDOW_MS,
  thumbnailKey,
  TRIM_EXPORTS_SQL,
} from "./historyCore.ts";
import { deleteThumbnails, thumbnailStore } from "./thumbnails.ts";

// Records one finished export, or skips it when history is off or the account
// has reached today's cap. `thumbnail` says whether one should follow.
export const recordExport = async (
  db: D1Database,
  userId: string,
  entry: ExportEntry,
  waitUntil: (promise: Promise<unknown>) => void
) => {
  const now = nowMs();
  const day = utcDay(now);
  const count = db.prepare(COUNT_SAVE_SQL).bind(day, userId, HISTORY_DAILY_CAP);
  const insert = db
    .prepare(RECORD_EXPORT_SQL)
    .bind(
      randomToken(12),
      userId,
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
  const thumbnails = db.prepare("SELECT thumbnails_enabled FROM users WHERE id = ?").bind(userId);
  // Trimming reads up to HISTORY_KEEP rows, so it runs on about one save in
  // ten. Pinned entries are never trimmed.
  const trim = db.prepare(TRIM_EXPORTS_SQL).bind(userId, HISTORY_KEEP);
  const [, result, user, trimmed] = await db.batch(
    Math.random() < 0.1 ? [count, insert, thumbnails, trim] : [count, insert, thumbnails]
  );
  // A repeat export of a post comes back with that post's entry.
  const saved = result.results[0] as { id: string; has_thumbnail: number } | undefined;
  if (trimmed) {
    const gone = (trimmed.results as { id: string; has_thumbnail: number }[])
      .filter((row) => row.has_thumbnail === 1)
      .map((row) => row.id);
    waitUntil(deleteThumbnails(userId, gone).catch(() => undefined));
  }
  const wantsThumbnail =
    (user.results[0] as { thumbnails_enabled: number } | undefined)?.thumbnails_enabled === 1;
  return {
    recorded: saved !== undefined,
    id: saved?.id ?? null,
    thumbnail: saved?.has_thumbnail === 0 && wantsThumbnail && thumbnailStore() !== null,
  };
};

const clearThumbnailFlag = (db: D1Database, userId: string, id: string) =>
  db.prepare("UPDATE exports SET has_thumbnail = 0 WHERE id = ? AND user_id = ?").bind(id, userId).run();

// Adds the thumbnail for an entry just recorded, once, while the account has
// thumbnails on. False when it isn't wanted; throws when storage fails.
export const saveThumbnail = async (
  db: D1Database,
  store: R2Bucket,
  userId: string,
  id: string,
  bytes: Uint8Array
) => {
  const claimed = await db
    .prepare(
      `UPDATE exports SET has_thumbnail = 1
       WHERE id = ? AND user_id = ? AND has_thumbnail = 0 AND created_at >= ?
         AND EXISTS (SELECT 1 FROM users WHERE id = ? AND thumbnails_enabled = 1)`
    )
    .bind(id, userId, nowMs() - THUMBNAIL_WINDOW_MS, userId)
    .run();
  if (claimed.meta.changes === 0) {
    return false;
  }
  const key = thumbnailKey(userId, id);
  try {
    await store.put(key, bytes, { httpMetadata: { contentType: "image/jpeg" } });
  } catch (error) {
    await clearThumbnailFlag(db, userId, id);
    throw error;
  }
  // Deleters change rows before clearing R2, so a put that raced one is
  // caught here and removed.
  let kept: unknown;
  try {
    kept = await db
      .prepare(
        `SELECT 1 AS ok FROM exports
         WHERE id = ? AND user_id = ? AND has_thumbnail = 1
           AND EXISTS (SELECT 1 FROM users WHERE id = ? AND thumbnails_enabled = 1)`
      )
      .bind(id, userId, userId)
      .first();
  } catch (error) {
    await store.delete(key);
    await clearThumbnailFlag(db, userId, id).catch(() => {});
    throw error;
  }
  if (!kept) {
    await store.delete(key);
    return false;
  }
  return true;
};

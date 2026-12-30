// Nightly upkeep for public links, run by the same cron as the thumbnail
// sweep. Sized for Workers Free (50 subrequests, 10 ms CPU): each step is a
// handful of D1 queries and R2 calls, and anything left over is picked up
// the next night.

import { HOUR_MS } from "../lib/time.ts";
import type { CleanupBucket, CleanupCursor, CleanupDb } from "./thumbnailCleanup.ts";
import {
  DELETED_KEEP_MS,
  LIVE_STATUSES,
  preservedKey,
  UNDER_CHILD_SAFETY_SQL,
  REMOVED_KEEP_MS,
  shareIdFromKey,
  shareKeys,
  SHARE_UPLOAD_WINDOW_MS,
  UP_STATUSES,
} from "./sharesCore.ts";

export const BATCH = 1000;
export const SWEEP_PAGES = 2;
// Leaves keys alone while an upload may still be in flight.
export const SWEEP_GRACE_MS = HOUR_MS;
export const SWEEP_CURSOR_KEY = "share-cleanup:after";

export interface ShareCleanupResult {
  expired: number;
  abandoned: number;
  purged: number;
  orphans: number;
}

interface Row {
  id: string;
  parts?: number;
}

const ids = (rows: Row[]) => rows.map((row) => row.id);

// R2 deletes at most 1000 keys at a time.
const deleteKeys = async (bucket: CleanupBucket, keys: string[]) => {
  for (let at = 0; at < keys.length; at += BATCH) {
    await bucket.delete(keys.slice(at, at + BATCH));
  }
};

export const cleanupShares = async (
  bucket: CleanupBucket,
  db: CleanupDb,
  cursor: CleanupCursor | null,
  now: number
): Promise<ShareCleanupResult> => {
  // Links past their 30 days: the image goes, the row stays a while so the
  // page can say it expired.
  const expired = (
      await db
        .prepare(
          `UPDATE shares SET status = 'expired' WHERE id IN (
             SELECT id FROM shares WHERE status IN ${LIVE_STATUSES} AND expires_at <= ?
               AND NOT ${UNDER_CHILD_SAFETY_SQL} LIMIT ?)
           RETURNING id, parts`
        )
        .bind(now, BATCH)
        .all<Row>()
    ).results;
  // Links whose image never arrived.
  const abandoned = (
      await db
        .prepare(
          `UPDATE shares SET status = 'deleted' WHERE id IN (
             SELECT id FROM shares WHERE status IN ('pending', 'uploading') AND created_at <= ? LIMIT ?)
           RETURNING id, parts`
        )
        .bind(now - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS, BATCH)
        .all<Row>()
    ).results;
  const gone = [...expired, ...abandoned];
  await deleteKeys(
    bucket,
    gone.flatMap((row) => shareKeys(row.id, row.parts))
  );

  // Removal records and preserved images are kept for a year; everything
  // else for 30 days after it would have expired.
  const preservedRows = (
    await db
      .prepare("SELECT id, parts FROM shares WHERE status = 'removed' AND preserved = 1 AND removed_at <= ? LIMIT ?")
      .bind(now - REMOVED_KEEP_MS, BATCH)
      .all<Row>()
  ).results;
  const preserved = ids(preservedRows);
  await deleteKeys(
    bucket,
    preservedRows.flatMap((row) => shareKeys(row.id, row.parts, preservedKey))
  );
  let purged = (
    await db
      .prepare("DELETE FROM shares WHERE id IN (SELECT value FROM json_each(?)) RETURNING id")
      .bind(JSON.stringify(preserved))
      .all<{ id: string }>()
  ).results.length;
  purged += (
    await db
      .prepare(
        `DELETE FROM shares WHERE id IN (
           SELECT id FROM shares WHERE
             (status IN ('expired', 'deleted') AND expires_at <= ? AND reports = 0)
             OR (status = 'removed' AND preserved = 0 AND removed_at <= ?)
           LIMIT ?)
         RETURNING id`
      )
      .bind(now - DELETED_KEEP_MS, now - REMOVED_KEEP_MS, BATCH)
      .all<{ id: string }>()
  ).results.length;

  // Images with no live row, e.g. when a delete in the background failed.
  let orphans = 0;
  let startAfter: string | undefined;
  let clearCursor: boolean;
  try {
    startAfter = (await cursor?.get(SWEEP_CURSOR_KEY)) ?? undefined;
    clearCursor = startAfter !== undefined;
  } catch (error) {
    clearCursor = true;
    console.error("share cleanup cursor read failed", error);
  }
  let finished = false;
  for (let page = 0; page < SWEEP_PAGES && !finished; page++) {
    const listing = await bucket.list({ prefix: "shares/", startAfter, limit: BATCH });
    const keys = listing.objects
      .filter((object) => now - object.uploaded.getTime() >= SWEEP_GRACE_MS)
      .flatMap((object) => {
        const id = shareIdFromKey(object.key);
        return id ? [{ id, key: object.key }] : [];
      });
    const candidates = [...new Set(keys.map((entry) => entry.id))];
    if (candidates.length > 0) {
      const { results } = await db
        .prepare(
          `SELECT id FROM shares WHERE id IN (SELECT value FROM json_each(?))
             AND status IN ${UP_STATUSES} AND (expires_at > ? OR status = 'held' OR ${UNDER_CHILD_SAFETY_SQL})`
        )
        .bind(JSON.stringify(candidates), now)
        .all<{ id: string }>();
      const kept = new Set(ids(results));
      const stale = keys.filter((entry) => !kept.has(entry.id)).map((entry) => entry.key);
      if (stale.length > 0) {
        await bucket.delete(stale);
        orphans += stale.length;
      }
    }
    finished = !listing.truncated || listing.objects.length === 0;
    startAfter = listing.objects.at(-1)?.key ?? startAfter;
  }
  if (finished) {
    if (clearCursor) {
      try {
        await cursor?.delete(SWEEP_CURSOR_KEY);
      } catch (error) {
        console.error("share cleanup cursor delete failed", error);
      }
    }
  } else if (startAfter) {
    try {
      await cursor?.put(SWEEP_CURSOR_KEY, startAfter);
    } catch (error) {
      console.error("share cleanup cursor write failed", error);
    }
  }

  return { expired: expired.length, abandoned: abandoned.length, purged, orphans };
};

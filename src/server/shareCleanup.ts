// Nightly upkeep for public links, run by the same cron as the thumbnail
// sweep. Sized for Workers Free (50 subrequests, 10 ms CPU): each step is
// bounded and gated by a shared SubrequestBudget, and anything left over is
// picked up the next night.

import { HOUR_MS, startOfUtcDay } from "../lib/time.ts";
import { tryCursor, type SubrequestBudget } from "./cleanupBudget.ts";
import type { CleanupBucket, CleanupCursor, CleanupDb } from "./thumbnailCleanup.ts";
import {
  DELETED_KEEP_MS,
  heldIdFromKey,
  heldKey,
  LIVE_STATUSES,
  parsePreservedKey,
  partCount,
  preservedKey,
  RECONCILE_SITE_STATS_SQL,
  REMOVED_KEEP_MS,
  SHARE_MAX_PARTS,
  SHARE_UPLOAD_WINDOW_MS,
  shareIdFromKey,
  shareKey,
  shareKeys,
  UNDER_CHILD_SAFETY_SQL,
  UP_STATUSES,
} from "./sharesCore.ts";

export const BATCH = 1000;
// Bounding each share query by maximum part expansion keeps every R2 batch
// delete to at most 1,000 keys (1 subrequest).
export const ROW_BATCH = Math.floor(BATCH / SHARE_MAX_PARTS);
export const SWEEP_PAGES = 2;
// Caps nightly held/ backfill so the three orphan sweeps always retain budget
// without altering the caller's SubrequestBudget reservation. Multi-part shares
// (> 2 parts) check existing held/ objects with a single list() call so shares
// up to SHARE_MAX_PARTS = 20 chunk cleanly across runs without deadlocking.
export const BACKFILL_SUBREQUEST_LIMIT = 16;
// Leaves keys alone while an upload may still be in flight.
export const SWEEP_GRACE_MS = HOUR_MS;
export const SWEEP_CURSOR_KEY = "share-cleanup:after";
export const PRESERVED_SWEEP_CURSOR_KEY = "preserved-cleanup:after";
export const HELD_SWEEP_CURSOR_KEY = "held-cleanup:after";
export const BACKFILL_CURSOR_KEY = "held-backfill:after";

export interface ShareCleanupObjectBody {
  body: ReadableStream | ArrayBuffer | Uint8Array<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
}

export interface ShareCleanupBucket extends CleanupBucket {
  head?(key: string): Promise<unknown>;
  get?(key: string): Promise<ShareCleanupObjectBody | null>;
  put?(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
}

export interface ShareCleanupResult {
  expired: number;
  abandoned: number;
  purged: number;
  orphans: number;
}

interface Row {
  id: string;
  parts?: number;
  preserved_prefix?: string | null;
}

const ids = (rows: Row[]) => rows.map((row) => row.id);

// R2 deletes at most 1000 keys at a time.
const deleteKeys = async (bucket: CleanupBucket, keys: string[], budget?: SubrequestBudget) => {
  for (let at = 0; at < keys.length; at += BATCH) {
    if (budget && !budget.trySpend(1)) {
      return false;
    }
    await bucket.delete(keys.slice(at, at + BATCH));
  }
  return true;
};

const backfillHeld = async (
  bucket: ShareCleanupBucket,
  db: CleanupDb,
  cursor: CleanupCursor | null,
  budget?: SubrequestBudget
): Promise<number> => {
  if (!bucket.head || !bucket.get || !bucket.put) {
    return 0;
  }
  let localUsed = 0;
  const canSpend = (count = 1) =>
    localUsed + count <= BACKFILL_SUBREQUEST_LIMIT && (!budget || budget.canSpend(count));
  const trySpend = (count = 1) => {
    if (!canSpend(count)) {
      return false;
    }
    if (budget && !budget.trySpend(count)) {
      return false;
    }
    localUsed += count;
    return true;
  };
  const endReserve = cursor ? 2 : 1;
  let afterId: string | null = null;
  let hadCursor = false;
  if (cursor) {
    if (!canSpend(1 + endReserve) || !trySpend(1)) {
      return 0;
    }
    const stored = await tryCursor(BACKFILL_CURSOR_KEY, () => cursor.get(BACKFILL_CURSOR_KEY));
    if (stored !== null) {
      afterId = stored;
      hadCursor = true;
    }
  }
  if (!trySpend(1)) {
    return 0;
  }
  let rows = (
    await db
      .prepare(
        `SELECT id, parts FROM shares
         WHERE status IN ${UP_STATUSES} AND ${UNDER_CHILD_SAFETY_SQL} AND quarantined = 0
           AND (? IS NULL OR id > ?)
         ORDER BY id
         LIMIT ?`
      )
      .bind(afterId, afterId, ROW_BATCH)
      .all<Row>()
  ).results;
  if (rows.length === 0 && afterId !== null) {
    // Reached the end of unquarantined shares on the prior run; wrap around.
    if (canSpend(1 + endReserve) && trySpend(1)) {
      rows = (
        await db
          .prepare(
            `SELECT id, parts FROM shares
             WHERE status IN ${UP_STATUSES} AND ${UNDER_CHILD_SAFETY_SQL} AND quarantined = 0
             ORDER BY id
             LIMIT ?`
          )
          .bind(ROW_BATCH)
          .all<Row>()
      ).results;
    }
  }
  let copied = 0;
  const quarantinedIds: string[] = [];
  let exhausted = false;
  let lastAttemptedId: string | null = null;
  for (const row of rows) {
    const parts = partCount(row.parts);
    let allHeld = true;
    let existingHeld: Set<string> | null = null;
    let attemptedRow = false;
    if (parts > 2) {
      // One prefix list checks all existing held/ parts for a multi-part share
      // in a single subrequest so shares up to SHARE_MAX_PARTS never deadlock.
      if (!canSpend(1 + endReserve) || !trySpend(1)) {
        exhausted = true;
        break;
      }
      attemptedRow = true;
      const listing = await bucket.list({ prefix: heldKey(row.id, 1), limit: BATCH });
      if (!listing.truncated) {
        existingHeld = new Set(listing.objects.map((object) => object.key));
      }
    }
    for (let part = 1; part <= parts; part++) {
      const targetKey = heldKey(row.id, part);
      if (existingHeld !== null) {
        if (existingHeld.has(targetKey)) {
          continue;
        }
      } else {
        // Keep subrequests reserved for the final D1 update and optional cursor write.
        if (!canSpend(1 + endReserve) || !trySpend(1)) {
          allHeld = false;
          exhausted = true;
          break;
        }
        attemptedRow = true;
        const existing = await bucket.head(targetKey);
        if (existing) {
          continue;
        }
      }
      if (!canSpend(2 + endReserve) || !trySpend(1)) {
        allHeld = false;
        exhausted = true;
        break;
      }
      attemptedRow = true;
      const source = await bucket.get(shareKey(row.id, part));
      if (!source) {
        allHeld = false;
        continue;
      }
      if (!trySpend(1)) {
        allHeld = false;
        exhausted = true;
        break;
      }
      const bytes = await new Response(source.body).arrayBuffer();
      await bucket.put(targetKey, bytes, {
        httpMetadata: { contentType: source.httpMetadata?.contentType ?? "image/png" },
      });
      copied++;
    }
    if (attemptedRow) {
      lastAttemptedId = row.id;
    }
    if (allHeld) {
      quarantinedIds.push(row.id);
    }
    if (exhausted) {
      break;
    }
  }
  if (quarantinedIds.length > 0 && trySpend(1)) {
    await db
      .prepare("UPDATE shares SET quarantined = 1 WHERE id IN (SELECT value FROM json_each(?)) RETURNING id")
      .bind(JSON.stringify(quarantinedIds))
      .all<{ id: string }>();
  }
  if (cursor) {
    const reachedEnd = !exhausted && rows.length < ROW_BATCH;
    if (reachedEnd) {
      if (hadCursor && trySpend(1)) {
        await tryCursor(BACKFILL_CURSOR_KEY, () => cursor.delete(BACKFILL_CURSOR_KEY));
      }
    } else if (lastAttemptedId !== null && trySpend(1)) {
      await tryCursor(BACKFILL_CURSOR_KEY, () => cursor.put(BACKFILL_CURSOR_KEY, lastAttemptedId));
    }
  }
  return copied;
};

interface SweepConfig {
  prefix: string;
  cursorKey: string;
  parseKey: (key: string) => { id: string; prefix?: string | null } | null;
  keptSql: string;
  keptArgs: (candidates: string[]) => unknown[];
  matchPrefix?: boolean;
}

const sweepPrefix = async (
  bucket: CleanupBucket,
  db: CleanupDb,
  cursor: CleanupCursor | null,
  now: number,
  config: SweepConfig,
  budget?: SubrequestBudget
): Promise<number> => {
  // Need at least 1 page (list + D1 + delete) plus KV get/put when a cursor store is used.
  if (budget && !budget.canSpend(cursor ? 5 : 3)) {
    return 0;
  }
  let startAfter: string | undefined;
  let hadCursor = false;
  if (cursor) {
    if (budget && !budget.trySpend(1)) {
      return 0;
    }
    const stored = await tryCursor(config.cursorKey, () => cursor.get(config.cursorKey));
    if (stored !== null) {
      startAfter = stored;
      hadCursor = true;
    }
  }

  let orphans = 0;
  let finished = false;
  let ranAnyPage = false;
  const pageReserve = cursor ? 4 : 3;

  for (let page = 0; page < SWEEP_PAGES && !finished; page++) {
    if (budget && !budget.canSpend(pageReserve)) {
      break;
    }
    if (budget && !budget.trySpend(1)) {
      break;
    }
    ranAnyPage = true;
    const listing = await bucket.list({ prefix: config.prefix, startAfter, limit: BATCH });
    const keys = listing.objects
      .filter((object) => now - object.uploaded.getTime() >= SWEEP_GRACE_MS)
      .flatMap((object) => {
        const parsed = config.parseKey(object.key);
        return parsed ? [{ id: parsed.id, prefix: parsed.prefix ?? null, key: object.key }] : [];
      });
    const candidates = [...new Set(keys.map((entry) => entry.id))];
    if (candidates.length > 0) {
      if (budget && !budget.trySpend(1)) {
        break;
      }
      const { results } = await db
        .prepare(config.keptSql)
        .bind(...config.keptArgs(candidates))
        .all<{ id: string; preserved_prefix?: string | null }>();
      let stale: string[];
      if (config.matchPrefix) {
        const kept = new Map(results.map((row) => [row.id, row.preserved_prefix ?? null]));
        stale = keys
          .filter((entry) => !kept.has(entry.id) || kept.get(entry.id) !== entry.prefix)
          .map((entry) => entry.key);
      } else {
        const kept = new Set(ids(results));
        stale = keys.filter((entry) => !kept.has(entry.id)).map((entry) => entry.key);
      }
      if (stale.length > 0) {
        if (budget && !budget.trySpend(1)) {
          break;
        }
        await bucket.delete(stale);
        orphans += stale.length;
      }
    }
    finished = !listing.truncated || listing.objects.length === 0;
    startAfter = listing.objects.at(-1)?.key ?? startAfter;
  }

  if (cursor && ranAnyPage) {
    if (finished) {
      if (hadCursor && (!budget || budget.trySpend(1))) {
        await tryCursor(config.cursorKey, () => cursor.delete(config.cursorKey));
      }
    } else if (startAfter && (!budget || budget.trySpend(1))) {
      await tryCursor(config.cursorKey, () => cursor.put(config.cursorKey, startAfter));
    }
  }

  return orphans;
};

export const cleanupShares = async (
  bucket: ShareCleanupBucket,
  db: CleanupDb,
  cursor: CleanupCursor | null,
  now: number,
  budget?: SubrequestBudget
): Promise<ShareCleanupResult> => {
  // Links past their 30 days: the image goes, the row stays a while so the
  // page can say it expired.
  let expired: Row[] = [];
  if (!budget || budget.canSpend(2)) {
    if (!budget || budget.trySpend(1)) {
      expired = (
        await db
          .prepare(
            `UPDATE shares SET status = 'expired' WHERE id IN (
               SELECT id FROM shares WHERE status IN ${LIVE_STATUSES} AND expires_at <= ?
                 AND NOT ${UNDER_CHILD_SAFETY_SQL} LIMIT ?)
             RETURNING id, parts`
          )
          .bind(now, ROW_BATCH)
          .all<Row>()
      ).results;
      await deleteKeys(
        bucket,
        expired.flatMap((row) => shareKeys(row.id, row.parts)),
        budget
      );
    }
  }

  // Links whose image never arrived.
  let abandoned: Row[] = [];
  if (!budget || budget.canSpend(2)) {
    if (!budget || budget.trySpend(1)) {
      abandoned = (
        await db
          .prepare(
            `UPDATE shares SET status = 'deleted' WHERE id IN (
               SELECT id FROM shares WHERE status IN ('pending', 'uploading') AND created_at <= ? LIMIT ?)
             RETURNING id, parts`
          )
          .bind(now - SHARE_UPLOAD_WINDOW_MS - SWEEP_GRACE_MS, ROW_BATCH)
          .all<Row>()
      ).results;
      await deleteKeys(
        bucket,
        abandoned.flatMap((row) => shareKeys(row.id, row.parts)),
        budget
      );
    }
  }

  // Removal records and preserved images are kept for a year; everything
  // else for 30 days after it would have expired.
  let purged = 0;
  if (!budget || budget.canSpend(3)) {
    if (!budget || budget.trySpend(1)) {
      const preservedRows = (
        await db
          .prepare(
            "SELECT id, parts, preserved_prefix FROM shares WHERE status = 'removed' AND preserved = 1 AND removed_at <= ? LIMIT ?"
          )
          .bind(now - REMOVED_KEEP_MS, ROW_BATCH)
          .all<Row>()
      ).results;
      if (preservedRows.length > 0) {
        const deleted = await deleteKeys(
          bucket,
          preservedRows.flatMap((row) =>
            shareKeys(row.id, row.parts, (shareId, part) => preservedKey(shareId, part, row.preserved_prefix))
          ),
          budget
        );
        if (deleted && (!budget || budget.trySpend(1))) {
          purged += (
            await db
              .prepare("DELETE FROM shares WHERE id IN (SELECT value FROM json_each(?)) RETURNING id")
              .bind(JSON.stringify(ids(preservedRows)))
              .all<{ id: string }>()
          ).results.length;
        }
      }
    }
  }

  if (!budget || budget.trySpend(1)) {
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
  }

  // Recompute the single-row site counter from the shares table so any
  // unexpected drift self-corrects nightly.
  if (!budget || budget.trySpend(1)) {
    await db.prepare(RECONCILE_SITE_STATS_SQL).bind(startOfUtcDay(now)).all();
  }

  // Ensure open child-safety shares have a copy under held/ before day 32.
  await backfillHeld(bucket, db, cursor, budget);

  // Images with no live row, e.g. when a delete in the background failed.
  let orphans = 0;
  orphans += await sweepPrefix(
    bucket,
    db,
    cursor,
    now,
    {
      prefix: "shares/",
      cursorKey: SWEEP_CURSOR_KEY,
      parseKey: (key) => {
        const id = shareIdFromKey(key);
        return id ? { id } : null;
      },
      keptSql: `SELECT id FROM shares WHERE id IN (SELECT value FROM json_each(?))
        AND status IN ${UP_STATUSES} AND (expires_at > ? OR status = 'held' OR ${UNDER_CHILD_SAFETY_SQL})`,
      keptArgs: (candidates) => [JSON.stringify(candidates), now],
    },
    budget
  );

  // Unreferenced preserved/ objects older than SWEEP_GRACE_MS (including
  // abandoned attempt prefixes that do not match shares.preserved_prefix).
  orphans += await sweepPrefix(
    bucket,
    db,
    cursor,
    now,
    {
      prefix: "preserved/",
      cursorKey: PRESERVED_SWEEP_CURSOR_KEY,
      parseKey: parsePreservedKey,
      keptSql: `SELECT id, preserved_prefix FROM shares WHERE id IN (SELECT value FROM json_each(?))
        AND ((status = 'removed' AND preserved = 1) OR (status IN ${UP_STATUSES} AND ${UNDER_CHILD_SAFETY_SQL}))`,
      keptArgs: (candidates) => [JSON.stringify(candidates)],
      matchPrefix: true,
    },
    budget
  );

  // Unreferenced held/ objects whose child-safety reports have closed.
  orphans += await sweepPrefix(
    bucket,
    db,
    cursor,
    now,
    {
      prefix: "held/",
      cursorKey: HELD_SWEEP_CURSOR_KEY,
      parseKey: (key) => {
        const id = heldIdFromKey(key);
        return id ? { id } : null;
      },
      keptSql: `SELECT id FROM shares WHERE id IN (SELECT value FROM json_each(?))
        AND status IN ${UP_STATUSES} AND ${UNDER_CHILD_SAFETY_SQL}`,
      keptArgs: (candidates) => [JSON.stringify(candidates)],
    },
    budget
  );

  return { expired: expired.length, abandoned: abandoned.length, purged, orphans };
};

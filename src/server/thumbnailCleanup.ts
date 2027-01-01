// Nightly sweep for thumbnails left in R2 after their history entry is gone,
// e.g. when a background delete failed. Sized for Workers Free (50
// subrequests, 10 ms CPU): each page of keys costs one R2 list, one D1 query
// and at most one R2 delete, and a run that hits the cap resumes from KV the
// next night.

import { HOUR_MS } from "../lib/time.ts";
import { tryCursor, type SubrequestBudget } from "./cleanupBudget.ts";
import { THUMBNAIL_WINDOW_MS } from "./historyCore.ts";

export const PAGE_SIZE = 1000;
export const MAX_PAGES = 5;
// Leaves keys alone while an upload or a delete may still be in flight.
export const GRACE_MS = HOUR_MS;
export const CURSOR_KEY = "thumbnail-cleanup:after";

const PREFIX = "thumbnails/";
const KEY = /^thumbnails\/([^/]+)\/([\w-]{1,64})\.jpg$/;

export interface CleanupObject {
  key: string;
  uploaded: Date;
}

export interface CleanupBucket {
  list(options: { prefix: string; startAfter?: string; limit: number }): Promise<{
    objects: CleanupObject[];
    truncated: boolean;
  }>;
  delete(keys: string[]): Promise<void>;
}

export interface CleanupDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
    };
  };
}

export interface CleanupCursor {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface CleanupResult {
  scanned: number;
  deleted: number;
  done: boolean;
}

export const parseThumbnailKey = (key: string) => {
  const match = KEY.exec(key);
  return match ? { userId: match[1], exportId: match[2] } : null;
};

// One query for the whole page: the ids go in as a JSON array.
const keptKeys = async (db: CleanupDb, exportIds: string[], now: number) => {
  const { results } = await db
    .prepare(
      `SELECT id, user_id FROM exports
       WHERE id IN (SELECT value FROM json_each(?))
         AND (has_thumbnail = 1 OR created_at >= ?)`
    )
    .bind(JSON.stringify(exportIds), now - THUMBNAIL_WINDOW_MS)
    .all<{ id: string; user_id: string }>();
  return new Set(results.map((row) => `${PREFIX}${row.user_id}/${row.id}.jpg`));
};

export const cleanupThumbnails = async (
  bucket: CleanupBucket,
  db: CleanupDb,
  cursor: CleanupCursor | null,
  now: number,
  budget?: SubrequestBudget
): Promise<CleanupResult> => {
  if (budget && !budget.canSpend(cursor ? 5 : 3)) {
    return { scanned: 0, deleted: 0, done: false };
  }
  let startAfter: string | undefined;
  let hadCursor = false;
  if (cursor) {
    if (budget && !budget.trySpend(1)) {
      return { scanned: 0, deleted: 0, done: false };
    }
    const stored = await tryCursor(CURSOR_KEY, () => cursor.get(CURSOR_KEY));
    if (stored !== null) {
      startAfter = stored;
      hadCursor = true;
    }
  }
  let scanned = 0;
  let deleted = 0;
  let ranAnyPage = false;
  const pageReserve = cursor ? 4 : 3;

  for (let page = 0; page < MAX_PAGES; page++) {
    if (budget && !budget.canSpend(pageReserve)) {
      break;
    }
    if (budget && !budget.trySpend(1)) {
      break;
    }
    ranAnyPage = true;
    const listing = await bucket.list({ prefix: PREFIX, startAfter, limit: PAGE_SIZE });
    scanned += listing.objects.length;

    const candidates = new Map<string, string>();
    for (const object of listing.objects) {
      const parsed = parseThumbnailKey(object.key);
      if (parsed && now - object.uploaded.getTime() >= GRACE_MS) {
        candidates.set(object.key, parsed.exportId);
      }
    }
    if (candidates.size > 0) {
      if (budget && !budget.trySpend(1)) {
        break;
      }
      const kept = await keptKeys(db, [...new Set(candidates.values())], now);
      const orphans = [...candidates.keys()].filter((key) => !kept.has(key));
      if (orphans.length > 0) {
        if (budget && !budget.trySpend(1)) {
          break;
        }
        await bucket.delete(orphans);
        deleted += orphans.length;
      }
    }

    if (!listing.truncated || listing.objects.length === 0) {
      if (cursor && hadCursor && (!budget || budget.trySpend(1))) {
        await tryCursor(CURSOR_KEY, () => cursor.delete(CURSOR_KEY));
      }
      return { scanned, deleted, done: true };
    }
    startAfter = listing.objects[listing.objects.length - 1].key;
  }

  if (cursor && ranAnyPage && startAfter && (!budget || budget.trySpend(1))) {
    await tryCursor(CURSOR_KEY, () => cursor.put(CURSOR_KEY, startAfter));
  }
  return { scanned, deleted, done: false };
};

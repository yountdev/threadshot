import { nowMs } from "./accounts";
import type { ExportEntry } from "./historyCore";
import { recordExportWith, saveThumbnailWith } from "./historyStore";
import { deleteThumbnails, thumbnailStore } from "./thumbnails";

// Records one finished export, or skips it when history is off or the account
// has reached today's cap. `thumbnail` says whether one should follow.
export const recordExport = (
  db: D1Database,
  userId: string,
  entry: ExportEntry,
  waitUntil: (promise: Promise<unknown>) => void
) =>
  recordExportWith(db, userId, entry, waitUntil, {
    hasThumbnailStore: thumbnailStore() !== null,
    deleteThumbnails,
    now: nowMs,
  });

// Adds the thumbnail for an entry just recorded, once, while the account has
// thumbnails on. False when it isn't wanted; throws when storage fails.
export const saveThumbnail = (
  db: D1Database,
  store: R2Bucket,
  userId: string,
  id: string,
  bytes: Uint8Array
) => saveThumbnailWith(db, store, userId, id, bytes, nowMs);

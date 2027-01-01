// Upload logic for PUT /api/me/shares/[id]/image, kept free of Worker bindings
// so tests can run it directly against SQLite and an in-memory bucket.

import { toHex } from "./authCore.ts";
import { readLimitedBody } from "./img.ts";
import { fail, json } from "./http.ts";
import {
  type ImageInfo,
  imageInfo,
  isShareId,
  partCount,
  partParam,
  SHARE_MAX_BYTES,
  SHARE_MAX_PARTS,
  SHARE_UPLOAD_WINDOW_MS,
  shareKey,
  shareKeys,
} from "./sharesCore.ts";

export interface UploadStatement {
  bind(...values: unknown[]): UploadStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface UploadDb {
  prepare(query: string): UploadStatement;
  batch(statements: UploadStatement[]): Promise<{ results: unknown[] }[]>;
}

export interface UploadObject {
  size?: number;
  checksums?: { md5?: ArrayBuffer };
}

export interface UploadStore {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<UploadObject | null>;
  head(key: string): Promise<UploadObject | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface UploadDeps {
  db: UploadDb;
  userId: string;
  store: UploadStore | null;
  limit: (name: "SHARE_LIMIT" | "SHARE_PART_LIMIT", key: string) => Promise<number>;
  now: () => number;
}

const unavailable = () => fail(503, "Accounts are unavailable right now. Try again later.");

const md5Of = (object: UploadObject | null) => (object?.checksums?.md5 ? toHex(object.checksums.md5) : null);

const isBlocked = async (db: UploadDb, md5: string | null) =>
  md5 !== null &&
  (await db.prepare("SELECT 1 AS ok FROM share_blocks WHERE kind = 'md5' AND value = ?").bind(md5).first()) !== null;

// Marks a pending or uploading share deleted, releases its reserved bytes from
// share_site_stats in the same atomic batch, and removes its R2 keys.
export const giveUp = async (db: UploadDb, userId: string, store: UploadStore, id: string, parts: number) => {
  await db
    .batch([
      db
        .prepare(
          `UPDATE share_site_stats
           SET stored_bytes = MAX(0, stored_bytes - COALESCE((
             SELECT COALESCE(bytes, ${SHARE_MAX_BYTES} * parts)
             FROM shares WHERE id = ?1 AND user_id = ?2 AND status IN ('pending', 'uploading')
           ), 0))
           WHERE id = 1`
        )
        .bind(id, userId),
      db
        .prepare("UPDATE shares SET status = 'deleted' WHERE id = ? AND user_id = ? AND status IN ('pending', 'uploading')")
        .bind(id, userId),
    ])
    .catch(() => undefined);
  await store.delete(shareKeys(id, parts)).catch(() => undefined);
};

export const addPart = async (
  deps: Pick<UploadDeps, "db" | "userId" | "now">,
  store: UploadStore,
  id: string,
  part: number,
  bytes: Uint8Array,
  info: ImageInfo
) => {
  try {
    const share = await deps.db
      .prepare("SELECT parts FROM shares WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at >= ?")
      .bind(id, deps.userId, deps.now() - SHARE_UPLOAD_WINDOW_MS)
      .first<{ parts: number }>();
    if (!share || part > share.parts) {
      return fail(404, "That link can't be found.");
    }
    const object = await store.put(shareKey(id, part), bytes, { httpMetadata: { contentType: info.type } });
    if (await isBlocked(deps.db, md5Of(object))) {
      await giveUp(deps.db, deps.userId, store, id, share.parts);
      return fail(422, "This image was taken down before and can't be shared.");
    }
    // Re-check status after writing to R2 so concurrent deletion or expiry
    // doesn't leave an orphaned part object behind.
    const after = await deps.db
      .prepare("SELECT status, created_at FROM shares WHERE id = ? AND user_id = ?")
      .bind(id, deps.userId)
      .first<{ status: string; created_at: number }>();
    if (after && after.status === "pending" && after.created_at >= deps.now() - SHARE_UPLOAD_WINDOW_MS) {
      return json({ id, part });
    }
    if (!after || (after.status !== "uploading" && after.status !== "live")) {
      await store.delete(shareKey(id, part)).catch(() => undefined);
    }
    return fail(404, "That link can't be found.");
  } catch {
    return unavailable();
  }
};

export const finish = async (
  deps: Pick<UploadDeps, "db" | "userId" | "now">,
  store: UploadStore,
  id: string,
  bytes: Uint8Array,
  info: ImageInfo
) => {
  const key = shareKey(id);
  let claimed: { parts: number } | null = null;
  try {
    // Claimed first, so only one upload can ever write this key.
    claimed = await deps.db
      .prepare(
        `UPDATE shares SET status = 'uploading'
         WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at >= ? RETURNING parts`
      )
      .bind(id, deps.userId, deps.now() - SHARE_UPLOAD_WINDOW_MS)
      .first<{ parts: number }>();
    if (!claimed) {
      return fail(404, "That link can't be found.");
    }
    const parts = partCount(claimed.parts);
    const others = await Promise.all(shareKeys(id, parts).slice(1).map((other) => store.head(other)));
    if (others.some((object) => !object)) {
      await giveUp(deps.db, deps.userId, store, id, parts);
      return fail(400, "Some of the images didn't arrive. Try again.");
    }
    // R2 works out the MD5 itself, which keeps hashing off the Worker's CPU.
    const object = await store.put(key, bytes, { httpMetadata: { contentType: info.type } });
    const md5 = md5Of(object);
    const total = others.reduce((sum, other) => sum + (other?.size ?? 0), bytes.length);
    const reserved = SHARE_MAX_BYTES * parts;
    const [, blocked, , live] = await deps.db.batch([
      deps.db
        .prepare(
          `UPDATE share_site_stats
           SET stored_bytes = MAX(0, stored_bytes - ?1)
           WHERE id = 1
             AND EXISTS (
               SELECT 1 FROM shares
               WHERE id = ?2 AND user_id = ?3 AND status = 'uploading'
                 AND EXISTS (SELECT 1 FROM share_blocks WHERE kind = 'md5' AND value = ?4)
             )`
        )
        .bind(reserved, id, deps.userId, md5 ?? ""),
      deps.db
        .prepare(
          `UPDATE shares SET status = 'deleted' WHERE id = ? AND user_id = ? AND status = 'uploading'
             AND EXISTS (SELECT 1 FROM share_blocks WHERE kind = 'md5' AND value = ?)
           RETURNING id`
        )
        .bind(id, deps.userId, md5 ?? ""),
      deps.db
        .prepare(
          `UPDATE share_site_stats
           SET stored_bytes = MAX(0, stored_bytes + ?1)
           WHERE id = 1
             AND EXISTS (
               SELECT 1 FROM shares
               WHERE id = ?2 AND user_id = ?3 AND status = 'uploading'
             )`
        )
        .bind(total - reserved, id, deps.userId),
      deps.db
        .prepare(
          `UPDATE shares SET status = 'live', content_type = ?, width = ?, height = ?, bytes = ?, md5 = ?
           WHERE id = ? AND user_id = ? AND status = 'uploading'
           RETURNING expires_at`
        )
        .bind(info.type, info.width, info.height, total, md5, id, deps.userId),
    ]);
    if (blocked.results.length > 0) {
      await store.delete(shareKeys(id, parts));
      return fail(422, "This image was taken down before and can't be shared.");
    }
    const row = live.results[0] as { expires_at: number } | undefined;
    if (!row) {
      // Deleted while the image was on its way.
      await store.delete(shareKeys(id, parts));
      return fail(404, "That link can't be found.");
    }
    return json({ id, expiresAt: row.expires_at });
  } catch {
    if (claimed) {
      await giveUp(deps.db, deps.userId, store, id, partCount(claimed.parts));
    }
    return unavailable();
  }
};

export const handleShareImageUpload = async (
  deps: UploadDeps,
  id: string | undefined,
  url: URL,
  request: Request
): Promise<Response> => {
  if (!isShareId(id) || !deps.store) {
    return fail(404, "That link can't be found.");
  }
  const part = partParam(url.searchParams.get("part"), SHARE_MAX_PARTS);
  if (part === null) {
    return fail(400, "That image can't be shared.");
  }
  // The link itself was already counted against SHARE_LIMIT, so only its last
  // step is; secondary parts use SHARE_PART_LIMIT to bound per-minute R2 writes.
  if (part === 1) {
    if ((await deps.limit("SHARE_LIMIT", deps.userId)) > 0) {
      return fail(429, "Too many links at once. Try again in a minute.");
    }
  } else if ((await deps.limit("SHARE_PART_LIMIT", deps.userId)) > 0) {
    return fail(429, "Too many images at once. Try again in a minute.");
  }
  const header = request.headers.get("Content-Length");
  if (header === null) {
    return fail(411, "That image needs a Content-Length.");
  }
  const length = Number(header);
  if (!Number.isInteger(length) || length <= 0) {
    return fail(400, "That image can't be shared.");
  }
  if (length > SHARE_MAX_BYTES) {
    return fail(413, "That image is too large to share. Try a shorter thread.");
  }
  const buffer = await readLimitedBody(request, SHARE_MAX_BYTES).catch(() => undefined);
  if (buffer === null) {
    return fail(413, "That image is too large to share. Try a shorter thread.");
  }
  const bytes = new Uint8Array(buffer ?? new ArrayBuffer(0));
  const info = imageInfo(bytes);
  if (!info) {
    return fail(400, "That image can't be shared.");
  }
  return part === 1 ? finish(deps, deps.store, id, bytes, info) : addPart(deps, deps.store, id, part, bytes, info);
};

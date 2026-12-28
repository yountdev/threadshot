import type { APIRoute } from "astro";

import { nowMs, requireUser, unavailable } from "../../../../../server/accounts.ts";
import { toHex } from "../../../../../server/authCore.ts";
import { limitVisitor } from "../../../../../server/edge.ts";
import { fail, json } from "../../../../../server/http.ts";
import { readLimitedBody } from "../../../../../server/img.ts";
import { shareStore } from "../../../../../server/shares.ts";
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
} from "../../../../../server/sharesCore.ts";

// The images for a link just made. Every part after the first comes first,
// each with ?part=N while the link waits; the first comes last and puts the
// link live, once all the others are there.
export const PUT: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  const store = shareStore();
  if (!isShareId(id) || !store) {
    return fail(404, "That link can't be found.");
  }
  const part = partParam(context.url.searchParams.get("part"), SHARE_MAX_PARTS);
  if (part === null) {
    return fail(400, "That image can't be shared.");
  }
  // The link itself was already counted, so only its last step is.
  if (part === 1 && (await limitVisitor("SHARE_LIMIT", context, auth.userId)) > 0) {
    return fail(429, "Too many links at once. Try again in a minute.");
  }
  const header = context.request.headers.get("Content-Length");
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
  const buffer = await readLimitedBody(context.request, SHARE_MAX_BYTES).catch(() => undefined);
  if (buffer === null) {
    return fail(413, "That image is too large to share. Try a shorter thread.");
  }
  const bytes = buffer ? new Uint8Array(buffer) : new Uint8Array();
  const info = imageInfo(bytes);
  if (!info) {
    return fail(400, "That image can't be shared.");
  }
  return part === 1 ? finish(auth, store, id, bytes, info) : addPart(auth, store, id, part, bytes, info);
};

type Auth = Exclude<Awaited<ReturnType<typeof requireUser>>, Response>;

const md5Of = (object: R2Object | null) => (object?.checksums?.md5 ? toHex(object.checksums.md5) : null);

const isBlocked = async (db: D1Database, md5: string | null) =>
  md5 !== null &&
  (await db.prepare("SELECT 1 AS ok FROM share_blocks WHERE kind = 'md5' AND value = ?").bind(md5).first()) !== null;

const giveUp = async (auth: Auth, store: R2Bucket, id: string, parts: number) => {
  await auth.db
    .prepare("UPDATE shares SET status = 'deleted' WHERE id = ? AND user_id = ? AND status IN ('pending', 'uploading')")
    .bind(id, auth.userId)
    .run()
    .catch(() => undefined);
  await store.delete(shareKeys(id, parts)).catch(() => undefined);
};

const addPart = async (auth: Auth, store: R2Bucket, id: string, part: number, bytes: Uint8Array, info: ImageInfo) => {
  try {
    const share = await auth.db
      .prepare("SELECT parts FROM shares WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at >= ?")
      .bind(id, auth.userId, nowMs() - SHARE_UPLOAD_WINDOW_MS)
      .first<{ parts: number }>();
    if (!share || part > share.parts) {
      return fail(404, "That link can't be found.");
    }
    const object = await store.put(shareKey(id, part), bytes, { httpMetadata: { contentType: info.type } });
    if (await isBlocked(auth.db, md5Of(object))) {
      await giveUp(auth, store, id, share.parts);
      return fail(422, "This image was taken down before and can't be shared.");
    }
    return json({ id, part });
  } catch {
    return unavailable();
  }
};

const finish = async (auth: Auth, store: R2Bucket, id: string, bytes: Uint8Array, info: ImageInfo) => {
  const key = shareKey(id);
  let claimed: { parts: number } | null = null;
  try {
    // Claimed first, so only one upload can ever write this key.
    claimed = await auth.db
      .prepare(
        `UPDATE shares SET status = 'uploading'
         WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at >= ? RETURNING parts`
      )
      .bind(id, auth.userId, nowMs() - SHARE_UPLOAD_WINDOW_MS)
      .first<{ parts: number }>();
    if (!claimed) {
      return fail(404, "That link can't be found.");
    }
    const parts = partCount(claimed.parts);
    const others = await Promise.all(shareKeys(id, parts).slice(1).map((other) => store.head(other)));
    if (others.some((object) => !object)) {
      await giveUp(auth, store, id, parts);
      return fail(400, "Some of the images didn't arrive. Try again.");
    }
    // R2 works out the MD5 itself, which keeps hashing off the Worker's CPU.
    const object = await store.put(key, bytes, { httpMetadata: { contentType: info.type } });
    const md5 = md5Of(object);
    const total = others.reduce((sum, other) => sum + (other?.size ?? 0), bytes.length);
    const [blocked, live] = await auth.db.batch([
      auth.db
        .prepare(
          `UPDATE shares SET status = 'deleted' WHERE id = ? AND user_id = ? AND status = 'uploading'
             AND EXISTS (SELECT 1 FROM share_blocks WHERE kind = 'md5' AND value = ?)
           RETURNING id`
        )
        .bind(id, auth.userId, md5 ?? ""),
      auth.db
        .prepare(
          `UPDATE shares SET status = 'live', content_type = ?, width = ?, height = ?, bytes = ?, md5 = ?
           WHERE id = ? AND user_id = ? AND status = 'uploading'
           RETURNING expires_at`
        )
        .bind(info.type, info.width, info.height, total, md5, id, auth.userId),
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
      await giveUp(auth, store, id, partCount(claimed.parts));
    }
    return unavailable();
  }
};

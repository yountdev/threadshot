import type { APIRoute } from "astro";

import { nowMs, requireUser, unavailable } from "../../../../../server/accounts";
import { limitVisitor } from "../../../../../server/edge";
import { fail, json } from "../../../../../server/http";
import { shareStore } from "../../../../../server/shares";
import {
  imageInfo,
  isShareId,
  SHARE_MAX_BYTES,
  SHARE_UPLOAD_WINDOW_MS,
  shareKey,
} from "../../../../../server/sharesCore";

const hex = (buffer: ArrayBuffer | undefined) =>
  buffer ? [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("") : null;

// The image for a link just made, once. The link goes live with it.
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
  if ((await limitVisitor("SHARE_LIMIT", context, auth.userId)) > 0) {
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
  const key = shareKey(id);
  let claimed: unknown = null;
  try {
    const bytes = new Uint8Array(await context.request.arrayBuffer());
    const info = imageInfo(bytes);
    if (!info) {
      return fail(400, "That image can't be shared.");
    }
    // Claimed first, so only one upload can ever write this key.
    claimed = await auth.db
      .prepare(
        `UPDATE shares SET status = 'uploading'
         WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at >= ? RETURNING id`
      )
      .bind(id, auth.userId, nowMs() - SHARE_UPLOAD_WINDOW_MS)
      .first();
    if (!claimed) {
      return fail(404, "That link can't be found.");
    }
    // R2 works out the MD5 itself, which keeps hashing off the Worker's CPU.
    const object = await store.put(key, bytes, { httpMetadata: { contentType: info.type } });
    const md5 = hex(object.checksums?.md5);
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
        .bind(info.type, info.width, info.height, bytes.length, md5, id, auth.userId),
    ]);
    if (blocked.results.length > 0) {
      await store.delete(key);
      return fail(422, "This image was taken down before and can't be shared.");
    }
    const row = live.results[0] as { expires_at: number } | undefined;
    if (!row) {
      // Deleted while the image was on its way.
      await store.delete(key);
      return fail(404, "That link can't be found.");
    }
    return json({ id, expiresAt: row.expires_at });
  } catch {
    if (claimed) {
      await store.delete(key).catch(() => undefined);
      await auth.db
        .prepare("UPDATE shares SET status = 'deleted' WHERE id = ? AND status = 'uploading'")
        .bind(id)
        .run()
        .catch(() => undefined);
    }
    return unavailable();
  }
};

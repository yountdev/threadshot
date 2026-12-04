import type { APIRoute } from "astro";

import { nowMs, requireUser, unavailable } from "../../../../../server/accounts";
import { limitVisitor } from "../../../../../server/edge";
import {
  isThumbnail,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_WINDOW_MS,
  thumbnailKey,
} from "../../../../../server/historyCore";
import { fail, json } from "../../../../../server/http";
import { thumbnailStore } from "../../../../../server/thumbnails";

const ID = /^[\w-]{1,64}$/;

// The key holds the signed-in user's id, so nobody can read another's.
export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id ?? "";
  const store = thumbnailStore();
  if (!ID.test(id) || !store) {
    return new Response(null, { status: 404 });
  }
  try {
    const object = await store.get(thumbnailKey(auth.userId, id));
    if (!object) {
      return new Response(null, { status: 404 });
    }
    return new Response(object.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=604800",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
};

// Adds the thumbnail for an entry just recorded, once, while the account has
// thumbnails on.
export const PUT: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id ?? "";
  const store = thumbnailStore();
  if (!ID.test(id) || !store) {
    return fail(404, "That entry isn't in your history.");
  }
  if ((await limitVisitor("HISTORY_LIMIT", context, auth.userId)) > 0) {
    return fail(429, "Too many exports at once. Try again in a minute.");
  }
  const header = context.request.headers.get("Content-Length");
  if (header === null) {
    return fail(411, "That thumbnail needs a Content-Length.");
  }
  const length = Number(header);
  if (!Number.isInteger(length) || length <= 0) {
    return fail(400, "That thumbnail can't be saved.");
  }
  if (length > THUMBNAIL_MAX_BYTES) {
    return fail(413, "That thumbnail is too large.");
  }
  const key = thumbnailKey(auth.userId, id);
  try {
    const bytes = new Uint8Array(await context.request.arrayBuffer());
    if (!isThumbnail(bytes)) {
      return fail(400, "That thumbnail can't be saved.");
    }
    const claimed = await auth.db
      .prepare(
        `UPDATE exports SET has_thumbnail = 1
         WHERE id = ? AND user_id = ? AND has_thumbnail = 0 AND created_at >= ?
           AND EXISTS (SELECT 1 FROM users WHERE id = ? AND thumbnails_enabled = 1)`
      )
      .bind(id, auth.userId, nowMs() - THUMBNAIL_WINDOW_MS, auth.userId)
      .run();
    if (claimed.meta.changes === 0) {
      return json({ saved: false });
    }
    try {
      await store.put(key, bytes, { httpMetadata: { contentType: "image/jpeg" } });
    } catch {
      await auth.db
        .prepare("UPDATE exports SET has_thumbnail = 0 WHERE id = ? AND user_id = ?")
        .bind(id, auth.userId)
        .run();
      return unavailable();
    }
    // Deleters change rows before clearing R2, so a put that raced one is
    // caught here and removed.
    let kept: unknown = null;
    try {
      kept = await auth.db
        .prepare(
          `SELECT 1 AS ok FROM exports
           WHERE id = ? AND user_id = ? AND has_thumbnail = 1
             AND EXISTS (SELECT 1 FROM users WHERE id = ? AND thumbnails_enabled = 1)`
        )
        .bind(id, auth.userId, auth.userId)
        .first();
    } catch {
      await store.delete(key);
      await auth.db
        .prepare("UPDATE exports SET has_thumbnail = 0 WHERE id = ? AND user_id = ?")
        .bind(id, auth.userId)
        .run()
        .catch(() => {});
      return unavailable();
    }
    if (!kept) {
      await store.delete(key);
      return json({ saved: false });
    }
    return json({ saved: true });
  } catch {
    return unavailable();
  }
};

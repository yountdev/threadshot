import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../../server/accounts.ts";
import { limitVisitor } from "../../../../../server/edge.ts";
import { saveThumbnail } from "../../../../../server/history.ts";
import { isThumbnail, THUMBNAIL_MAX_BYTES, thumbnailKey } from "../../../../../server/historyCore.ts";
import { fail, json } from "../../../../../server/http.ts";
import { readLimitedBody } from "../../../../../server/img.ts";
import { thumbnailStore } from "../../../../../server/thumbnails.ts";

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
  const buffer = await readLimitedBody(context.request, THUMBNAIL_MAX_BYTES).catch(() => undefined);
  if (buffer === null) {
    return fail(413, "That thumbnail is too large.");
  }
  if (!buffer) {
    return fail(400, "That thumbnail can't be saved.");
  }
  const bytes = new Uint8Array(buffer);
  if (!isThumbnail(bytes)) {
    return fail(400, "That thumbnail can't be saved.");
  }
  try {
    return json({ saved: await saveThumbnail(auth.db, store, auth.userId, id, bytes) });
  } catch {
    return unavailable();
  }
};

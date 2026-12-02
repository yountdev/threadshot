import type { APIRoute } from "astro";

import { database, nowMs } from "../../../server/accounts";
import { imageHeaders, shareStore } from "../../../server/shares";
import { isShareId, shareKey, shareView } from "../../../server/sharesCore";

const gone = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

// The picture behind a live link. It is read from R2 on every request, so a
// deleted or removed link stops showing at once (apart from copies other
// sites made for their previews). Only browsers may keep it, for five
// minutes; shared caches may not.
export const GET: APIRoute = async ({ params }) => {
  const id = params.id;
  const db = database();
  const store = shareStore();
  if (!isShareId(id) || !db || !store) {
    return gone(404);
  }
  try {
    const row = await db
      .prepare("SELECT status, expires_at, content_type FROM shares WHERE id = ?")
      .bind(id)
      .first<{ status: string; expires_at: number; content_type: string | null }>();
    const view = shareView(row, nowMs());
    if (view.state !== "live" || !row) {
      return gone(view.state === "missing" ? 404 : 410);
    }
    const object = await store.get(shareKey(id));
    if (!object) {
      return gone(404);
    }
    return new Response(object.body, {
      headers: {
        ...imageHeaders(row.content_type ?? "image/png", "private, max-age=300"),
        "Content-Disposition": `inline; filename="threadshot-${id}.${row.content_type === "image/jpeg" ? "jpg" : "png"}"`,
      },
    });
  } catch {
    return gone(503);
  }
};

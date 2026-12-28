import type { APIRoute } from "astro";

import { database, nowMs } from "../../../server/accounts";
import { imageHeaders, shareStore } from "../../../server/shares";
import { isShareId, partCount, partParam, shareKey, shareView } from "../../../server/sharesCore";

const gone = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

// The picture behind a live link. It is read from R2 on every request, so a
// deleted or removed link stops showing at once (apart from copies other
// sites made for their previews). Only browsers may keep it, for five
// minutes; shared caches may not.
// A split post's other images are at ?part=2 and on.
export const GET: APIRoute = async ({ params, url }) => {
  const id = params.id;
  const db = database();
  const store = shareStore();
  if (!isShareId(id) || !db || !store) {
    return gone(404);
  }
  try {
    const row = await db
      .prepare("SELECT status, expires_at, content_type, parts FROM shares WHERE id = ?")
      .bind(id)
      .first<{ status: string; expires_at: number; content_type: string | null; parts: number }>();
    const view = shareView(row, nowMs());
    if (view.state !== "live" || !row) {
      return gone(view.state === "missing" ? 404 : 410);
    }
    const part = partParam(url.searchParams.get("part"), partCount(row.parts));
    const object = part === null ? null : await store.get(shareKey(id, part));
    if (!object || part === null) {
      return gone(404);
    }
    // Each part was fitted on its own, so it may be a PNG or a JPEG.
    const type = object.httpMetadata?.contentType ?? row.content_type ?? "image/png";
    const name = part > 1 ? `threadshot-${id}-${part}` : `threadshot-${id}`;
    return new Response(object.body, {
      headers: {
        ...imageHeaders(type, "private, max-age=300"),
        "Content-Disposition": `inline; filename="${name}.${type === "image/jpeg" ? "jpg" : "png"}"`,
      },
    });
  } catch {
    return gone(503);
  }
};

import type { APIRoute } from "astro";

import { unavailable } from "../../../../../server/accounts";
import { imageHeaders, requireAdmin, shareStore } from "../../../../../server/shares";
import { isShareId, shareKey, UNDER_CHILD_SAFETY_SQL } from "../../../../../server/sharesCore";

// Any link's image while it's still in shares/, held ones included, for
// review. Preserved images and shares with open child-safety reports are never shown here.
export const GET: APIRoute = async (context) => {
  const auth = await requireAdmin(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  const store = shareStore();
  if (!isShareId(id) || !store) {
    return new Response(null, { status: 404 });
  }
  try {
    const share = await auth.db
      .prepare(`SELECT ${UNDER_CHILD_SAFETY_SQL} AS restricted FROM shares WHERE id = ?`)
      .bind(id)
      .first<{ restricted: number }>();
    if (!share) {
      return new Response(null, { status: 404 });
    }
    if (share.restricted) {
      return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    const object = await store.get(shareKey(id));
    if (!object) {
      return new Response(null, { status: 404 });
    }
    return new Response(object.body, {
      headers: imageHeaders(object.httpMetadata?.contentType ?? "image/png", "private, no-store", "same-origin"),
    });
  } catch {
    return unavailable();
  }
};

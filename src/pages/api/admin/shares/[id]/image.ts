import type { APIRoute } from "astro";

import { imageHeaders, requireAdmin, shareStore } from "../../../../../server/shares";
import { isShareId, shareKey } from "../../../../../server/sharesCore";

// Any link's image while it's still in shares/, held ones included, for
// review. Preserved images are never shown here.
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
  const object = await store.get(shareKey(id));
  if (!object) {
    return new Response(null, { status: 404 });
  }
  return new Response(object.body, {
    headers: imageHeaders(object.httpMetadata?.contentType ?? "image/png", "private, no-store"),
  });
};

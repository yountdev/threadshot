import type { APIRoute } from "astro";

import { fail, json, requireUser, unavailable } from "../../../../server/accounts";
import { deleteThumbnails } from "../../../../server/thumbnails";

export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  if (!id) {
    return fail(404, "That entry isn't in your history.");
  }
  try {
    const row = await auth.db
      .prepare("DELETE FROM exports WHERE id = ? AND user_id = ? RETURNING has_thumbnail")
      .bind(id, auth.userId)
      .first<{ has_thumbnail: number }>();
    if (!row) {
      return fail(404, "That entry isn't in your history.");
    }
    if (row.has_thumbnail === 1) {
      context.locals.cfContext.waitUntil(deleteThumbnails(auth.userId, [id]).catch(() => undefined));
    }
    return json({ deleted: true });
  } catch {
    return unavailable();
  }
};

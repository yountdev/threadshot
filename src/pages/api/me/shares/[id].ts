import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../server/accounts";
import { fail, json } from "../../../../server/http";
import { deleteShareImages, deleteSharesSql, type ShareImages } from "../../../../server/shares";
import { isShareId, releaseShareBytesSql, UNDER_CHILD_SAFETY_SQL } from "../../../../server/sharesCore";

// Takes one link down. The page then says its owner deleted it.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  if (!isShareId(id)) {
    return fail(404, "That link isn't yours or is already gone.");
  }
  try {
    const [, deleted] = await auth.db.batch([
      auth.db.prepare(releaseShareBytesSql("id = ? AND user_id = ?")).bind(id, auth.userId),
      auth.db.prepare(deleteSharesSql("id = ? AND user_id = ?")).bind(id, auth.userId),
    ]);
    const row = deleted.results[0] as ShareImages | undefined;
    if (!row) {
      const held = await auth.db
        .prepare(`SELECT 1 AS ok FROM shares WHERE id = ? AND user_id = ? AND (status = 'held' OR ${UNDER_CHILD_SAFETY_SQL})`)
        .bind(id, auth.userId)
        .first();
      return held
        ? fail(409, "This link is being reviewed after a report, so it can't be deleted yet.")
        : fail(404, "That link isn't yours or is already gone.");
    }
    context.locals.cfContext.waitUntil(deleteShareImages([row]).catch(() => undefined));
    return json({ deleted: true });
  } catch {
    return unavailable();
  }
};

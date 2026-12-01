import type { APIRoute } from "astro";

import { fail, json, requireUser, unavailable } from "../../../../server/accounts";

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
    const result = await auth.db
      .prepare("DELETE FROM exports WHERE id = ? AND user_id = ?")
      .bind(id, auth.userId)
      .run();
    return result.meta.changes > 0 ? json({ deleted: true }) : fail(404, "That entry isn't in your history.");
  } catch {
    return unavailable();
  }
};

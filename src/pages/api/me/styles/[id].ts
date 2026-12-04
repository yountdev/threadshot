import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json } from "../../../../server/http";

export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("HISTORY_LIMIT", context, `styles:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const id = context.params.id;
  try {
    const row = id
      ? await auth.db
          .prepare("DELETE FROM styles WHERE id = ? AND user_id = ? RETURNING id")
          .bind(id, auth.userId)
          .first<{ id: string }>()
      : null;
    return row ? json({ deleted: true }) : fail(404, "That style is already gone.");
  } catch {
    return unavailable();
  }
};

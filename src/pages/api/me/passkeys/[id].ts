import type { APIRoute } from "astro";

import {
  fail,
  json,
  otherSessionsStatement,
  readJson,
  requireUser,
  unavailable,
} from "../../../../server/accounts";
import { cleanPasskeyName } from "../../../../server/authCore";

export const PATCH: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  const name = cleanPasskeyName((await readJson(context.request)).name);
  if (!name) {
    return fail(400, "Give the passkey a name.");
  }
  try {
    const result = await auth.db
      .prepare("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?")
      .bind(name, context.params.id, auth.userId)
      .run();
    return result.meta.changes ? json({ name }) : fail(404, "That passkey isn't on your account.");
  } catch {
    return unavailable();
  }
};

// The last passkey stays, so an account can always be signed in to.
export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const counts = await auth.db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(id = ?) AS mine FROM passkeys WHERE user_id = ?`
      )
      .bind(context.params.id, auth.userId)
      .first<{ total: number; mine: number | null }>();
    if (!counts?.mine) {
      return fail(404, "That passkey isn't on your account.");
    }
    if (counts.total <= 1) {
      return fail(400, "Add another passkey before removing this one.");
    }
    const [result] = await auth.db.batch([
      auth.db
        .prepare(
          `DELETE FROM passkeys WHERE id = ? AND user_id = ?
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
        )
        .bind(context.params.id, auth.userId, auth.userId),
      await otherSessionsStatement(auth.db, context, auth.userId),
    ]);
    if (!result.meta.changes) {
      return fail(400, "Add another passkey before removing this one.");
    }
    return json({ removed: true });
  } catch {
    return unavailable();
  }
};

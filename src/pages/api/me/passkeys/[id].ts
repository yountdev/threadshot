import type { APIRoute } from "astro";

import { otherSessionsStatement, requireUser, unavailable } from "../../../../server/accounts";
import { LAST_PASSKEY_MESSAGE, passkeyRemovalBlock } from "../../../../lib/passkeyRemoval";
import { cleanPasskeyName } from "../../../../server/authCore";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";

export const PATCH: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `passkey:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const name = cleanPasskeyName(body.name);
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

export const DELETE: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `passkey:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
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
    const block = passkeyRemovalBlock(counts.total);
    if (block) {
      return fail(400, block);
    }
    const [result] = await auth.db.batch([
      auth.db
        .prepare(
          `DELETE FROM passkeys WHERE id = ? AND user_id = ?
           AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`
        )
        .bind(context.params.id, auth.userId, auth.userId),
      await otherSessionsStatement(auth.db, context, auth.userId),
      auth.db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(auth.userId),
    ]);
    if (!result.meta.changes) {
      return fail(400, LAST_PASSKEY_MESSAGE);
    }
    return json({ removed: true });
  } catch {
    return unavailable();
  }
};

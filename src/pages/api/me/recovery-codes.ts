import type { APIRoute } from "astro";

import {
  otherSessionsStatement,
  recoveryCodeStatements,
  requireUser,
  unavailable,
} from "../../../server/accounts";
import { limitVisitor } from "../../../server/edge";
import { fail, json } from "../../../server/http";

// New codes replace all the old ones, used or not, and sign out other browsers.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `recovery:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  try {
    const { codes, statements } = await recoveryCodeStatements(auth.db, auth.userId);
    await auth.db.batch([
      ...statements,
      await otherSessionsStatement(auth.db, context, auth.userId),
      auth.db.prepare("DELETE FROM shortcut_keys WHERE user_id = ?").bind(auth.userId),
    ]);
    return json({ recoveryCodes: codes });
  } catch {
    return unavailable();
  }
};

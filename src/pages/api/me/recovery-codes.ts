import type { APIRoute } from "astro";

import {
  json,
  otherSessionsStatement,
  recoveryCodeStatements,
  requireUser,
  unavailable,
} from "../../../server/accounts";

// New codes replace all the old ones, used or not, and sign out other browsers.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const { codes, statements } = await recoveryCodeStatements(auth.db, auth.userId);
    await auth.db.batch([
      ...statements,
      await otherSessionsStatement(auth.db, context, auth.userId),
    ]);
    return json({ recoveryCodes: codes });
  } catch {
    return unavailable();
  }
};

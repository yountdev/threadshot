import type { APIRoute } from "astro";

import { json, replaceRecoveryCodes, requireUser, unavailable } from "../../../server/accounts";

// New codes replace all the old ones, used or not.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    return json({ recoveryCodes: await replaceRecoveryCodes(auth.db, auth.userId) });
  } catch {
    return unavailable();
  }
};

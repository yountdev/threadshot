import type { APIRoute } from "astro";

import { database, endSession, isAllowedRequest } from "../../../server/accounts";
import { SESSION_COOKIE } from "../../../server/authCore";
import { fail, json } from "../../../server/http";

export const POST: APIRoute = async (context) => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const db = database();
  try {
    if (db) {
      await endSession(db, context);
    }
  } catch {
    // The cookie is still cleared below.
  }
  context.cookies.delete(SESSION_COOKIE, { path: "/" });
  return json({ signedOut: true });
};

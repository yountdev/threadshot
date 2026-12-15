import type { APIRoute } from "astro";

import { clearSessionCookies, database, endSession, isAllowedRequest } from "../../../server/accounts";
import { limitVisitor, visitorOf } from "../../../server/edge";
import { fail, json } from "../../../server/http";

export const POST: APIRoute = async (context) => {
  if (!isAllowedRequest(context)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  if ((await limitVisitor("AUTH_LIMIT", context, `logout:${visitorOf(context)}`)) > 0) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const db = database();
  try {
    if (db) {
      await endSession(db, context);
    }
  } catch {
    // The cookie is still cleared below.
  }
  clearSessionCookies(context.cookies, context.url);
  return json({ signedOut: true });
};

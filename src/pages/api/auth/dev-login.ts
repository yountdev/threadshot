import type { APIRoute } from "astro";

import { authLimited, database, nowMs, startSession, unavailable } from "../../../server/accounts.ts";
import { bearerToken, DEV_TEST_USER_ID, devLoginAllowed } from "../../../server/devLoginCore.ts";
import { fail, json } from "../../../server/http.ts";
import { workerEnv } from "../../../server/workerEnv.ts";

// Signs into the one fixed test account, so automated checks can reach account
// features without a passkey. Needs a preview or dev build, a host other than
// threadshot.app, and the DEV_LOGIN_TOKEN secret (set on previews only).
export const POST: APIRoute = async (context) => {
  if (!(__PREVIEW_BUILD__ || import.meta.env.DEV)) {
    return new Response(null, { status: 404 });
  }
  if (await authLimited(context)) {
    return fail(429, "Too many attempts. Wait a minute and try again.");
  }
  const allowed = devLoginAllowed({
    secret: workerEnv().DEV_LOGIN_TOKEN,
    provided: bearerToken(context.request.headers.get("Authorization")),
    hostname: context.url.hostname,
  });
  if (!allowed) {
    return new Response(null, { status: 404 });
  }
  const db = database();
  if (!db) {
    return unavailable();
  }
  try {
    await db
      .prepare("INSERT OR IGNORE INTO users (id, created_at, history_enabled) VALUES (?, ?, 1)")
      .bind(DEV_TEST_USER_ID, nowMs())
      .run();
    await startSession(db, context, DEV_TEST_USER_ID);
    return json({ signedIn: true, userId: DEV_TEST_USER_ID });
  } catch {
    return unavailable();
  }
};

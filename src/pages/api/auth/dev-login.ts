import type { APIRoute } from "astro";

import { authLimited, database } from "../../../server/accounts";
import { handleDevLogin } from "../../../server/authHandlers";
import { getEnv } from "../../../server/workerEnv";

// Signs into the one fixed test account, so automated checks can reach account
// features without a passkey. Needs a preview or dev build, a host other than
// threadshot.app, and the DEV_LOGIN_TOKEN secret (set on previews only).
export const POST: APIRoute = (context) => {
  if (!(__PREVIEW_BUILD__ || import.meta.env.DEV)) {
    return new Response(null, { status: 404 });
  }
  return handleDevLogin(context, {
    enabled: true,
    secret: getEnv().DEV_LOGIN_TOKEN,
    db: database(),
    isRateLimited: () => authLimited(context),
  });
};

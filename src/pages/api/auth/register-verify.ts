import type { APIRoute } from "astro";

import { authLimited, database } from "../../../server/accounts";
import { handleRegisterVerify } from "../../../server/authHandlers";

// Checks the new passkey. A new account also gets its recovery codes, shown
// once in the reply, and starts signed in.
export const POST: APIRoute = (context) =>
  handleRegisterVerify(context, {
    db: database(),
    isRateLimited: () => authLimited(context),
  });

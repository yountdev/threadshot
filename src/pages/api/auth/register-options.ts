import type { APIRoute } from "astro";

import { authLimited, database, passesTurnstile } from "../../../server/accounts";
import { handleRegisterOptions } from "../../../server/authHandlers";

// Starts making a passkey: for a new account, or, when signed in, another
// passkey on the same account.
export const POST: APIRoute = (context) =>
  handleRegisterOptions(context, {
    db: database(),
    isRateLimited: () => authLimited(context),
    passesTurnstile,
  });

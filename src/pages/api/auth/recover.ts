import type { APIRoute } from "astro";

import { authLimited, database } from "../../../server/accounts";
import { handleRecover } from "../../../server/authHandlers";

// One recovery code signs in once, so its owner can add a new passkey. Every
// other session on the account ends.
export const POST: APIRoute = (context) =>
  handleRecover(context, {
    db: database(),
    isRateLimited: () => authLimited(context),
  });

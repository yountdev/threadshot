import type { APIRoute } from "astro";

import { authLimited, database } from "../../../server/accounts";
import { handleLoginOptions } from "../../../server/authHandlers";

// No username: the browser offers whichever passkeys it holds for this site.
export const POST: APIRoute = (context) =>
  handleLoginOptions(context, {
    db: database(),
    isRateLimited: () => authLimited(context),
  });

import type { APIRoute } from "astro";

import { authLimited, database } from "../../../server/accounts";
import { handleLoginVerify } from "../../../server/authHandlers";

export const POST: APIRoute = (context) =>
  handleLoginVerify(context, {
    db: database(),
    isRateLimited: () => authLimited(context),
  });

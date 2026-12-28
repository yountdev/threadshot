import type { APIRoute } from "astro";

import { database } from "../../../server/accounts";
import { handleLogout } from "../../../server/authHandlers";
import { limitVisitor, visitorOf } from "../../../server/edge";

export const POST: APIRoute = (context) =>
  handleLogout(context, {
    db: database(),
    isRateLimited: async () =>
      (await limitVisitor("AUTH_LIMIT", context, `logout:${visitorOf(context)}`)) > 0,
  });

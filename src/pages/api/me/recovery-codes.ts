import type { APIRoute } from "astro";

import { authHandlerDeps } from "../../../server/accounts";
import { handleRegenerateRecoveryCodes } from "../../../server/authHandlers";

// New codes replace all the old ones, used or not, and sign out other browsers.
export const POST: APIRoute = (context) =>
  handleRegenerateRecoveryCodes(context, authHandlerDeps(context));

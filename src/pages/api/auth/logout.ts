import type { APIRoute } from "astro";

import { authHandlerDeps } from "../../../server/accounts";
import { handleLogout } from "../../../server/authHandlers";

export const POST: APIRoute = (context) => handleLogout(context, authHandlerDeps(context));

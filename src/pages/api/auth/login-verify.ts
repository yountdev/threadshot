import type { APIRoute } from "astro";

import { authHandlerDeps } from "../../../server/accounts";
import { handleLoginVerify } from "../../../server/authHandlers";

export const POST: APIRoute = (context) => handleLoginVerify(context, authHandlerDeps(context));

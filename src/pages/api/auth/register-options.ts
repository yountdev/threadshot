import type { APIRoute } from "astro";

import { authHandlerDeps } from "../../../server/accounts";
import { handleRegisterOptions } from "../../../server/authHandlers";

// Starts making a passkey: for a new account, or, when signed in, another
// passkey on the same account.
export const POST: APIRoute = (context) => handleRegisterOptions(context, authHandlerDeps(context));

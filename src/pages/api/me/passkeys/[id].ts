import type { APIRoute } from "astro";

import { authHandlerDeps } from "../../../../server/accounts";
import { handleDeletePasskey, handleRenamePasskey } from "../../../../server/authHandlers";

export const PATCH: APIRoute = (context) => handleRenamePasskey(context, authHandlerDeps(context));

export const DELETE: APIRoute = (context) => handleDeletePasskey(context, authHandlerDeps(context));

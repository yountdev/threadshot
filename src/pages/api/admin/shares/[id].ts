import type { APIRoute } from "astro";

import { nowMs, unavailable } from "../../../../server/accounts.ts";
import { fail, json, readJson } from "../../../../server/http.ts";
import { isAdminAction, runAdminAction } from "../../../../server/shareAdmin.ts";
import { requireAdmin } from "../../../../server/shares.ts";
import { isShareId } from "../../../../server/sharesCore.ts";

export const POST: APIRoute = async (context) => {
  const auth = await requireAdmin(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const { action } = body;
  if (!isShareId(id) || !isAdminAction(action)) {
    return fail(400, "Unknown link or action.");
  }
  try {
    const result = await runAdminAction(auth.db, id, action, nowMs());
    return result.ok ? json({ message: result.message }) : fail(result.status, result.error);
  } catch {
    return unavailable();
  }
};

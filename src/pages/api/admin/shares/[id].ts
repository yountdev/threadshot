import type { APIRoute } from "astro";

import { nowMs, unavailable } from "../../../../server/accounts";
import { fail, json, readJson } from "../../../../server/http";
import { isAdminAction, runAdminAction } from "../../../../server/shareAdmin";
import { requireAdmin, shareStore } from "../../../../server/shares";
import { isShareId } from "../../../../server/sharesCore";

export const POST: APIRoute = async (context) => {
  const auth = await requireAdmin(context);
  if (auth instanceof Response) {
    return auth;
  }
  const id = context.params.id;
  const { action } = await readJson(context.request);
  if (!isShareId(id) || !isAdminAction(action)) {
    return fail(400, "Unknown link or action.");
  }
  try {
    const result = await runAdminAction(auth.db, id, action, nowMs(), shareStore());
    return result.ok ? json({ message: result.message }) : fail(result.status, result.error);
  } catch {
    return unavailable();
  }
};

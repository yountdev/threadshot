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
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const { action } = body;
  if (!isShareId(id) || !isAdminAction(action)) {
    return fail(400, "Unknown link or action.");
  }
  try {
    const result = await runAdminAction(auth.db, id, action, nowMs(), shareStore());
    if (result.ok) {
      return json({ message: result.message });
    }
    return json(
      {
        error: result.error,
        ...(result.expectedParts !== undefined ? { expectedParts: result.expectedParts } : {}),
        ...(result.copiedParts !== undefined ? { copiedParts: result.copiedParts } : {}),
        ...(result.missingParts !== undefined ? { missingParts: result.missingParts } : {}),
      },
      result.status
    );
  } catch {
    return unavailable();
  }
};
